import { describe, expect, test } from "bun:test";
import { MaileryClient } from "../src/client.js";
import type { CreateCheckoutInput } from "../src/types.js";

function fixture(options: { sessionToken?: string; retries?: number; respond?: (attempt: number) => Response | Promise<Response> } = {}) {
  const calls: Array<{ url: string; method: string | undefined; auth: string | null; key: string | null; body: unknown }> = [];
  const client = new MaileryClient({
    baseUrl: "https://mailery.test", sessionToken: options.sessionToken, retries: options.retries ?? 0, sleep: async () => {},
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method, auth: headers.get("authorization"), key: headers.get("idempotency-key"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return options.respond?.(calls.length) ?? Response.json({ url: "https://checkout.example.test/session", amount_cents: 1000, currency: "usd" });
    },
  });
  return { client, calls };
}

test("country policy remains a passive unauthenticated compatibility read", async () => {
  const { client, calls } = fixture({ respond: () => Response.json({ version: "historical-version", restricted_countries: ["RO"], required_declarations: ["billingCountry", "residenceCountry"] }) });
  expect(await client.getCheckoutCountryPolicy()).toMatchObject({ version: "historical-version", restricted_countries: ["RO"] });
  expect(calls).toEqual([{ url: "https://mailery.test/api/v1/billing/countries", method: "GET", auth: null, key: null, body: undefined }]);
});

for (const input of [
  { kind: "subscription", plan: "pro", idempotencyKey: "stable-pro-purchase" },
  { kind: "subscription", plan: "scale", idempotencyKey: "stable-scale-purchase" },
  { kind: "credit_pack", credits: 1000, idempotencyKey: "stable-credit-purchase" },
] satisfies CreateCheckoutInput[]) {
  test(`direct checkout sends exact ${input.kind} selection without a preliminary read`, async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session" });
    expect(await client.createCheckout(input)).toBe("https://checkout.example.test/session");
    const { idempotencyKey, ...selection } = input;
    expect(calls).toEqual([{ url: "https://mailery.test/api/v1/billing/checkout", method: "POST", auth: "Bearer synthetic-session", key: idempotencyKey, body: { ...selection, checkoutProtocol: "stripe-direct-v1" } }]);
  });
}

describe("checkout validation happens before HTTP", () => {
  test("requires an explicit supported selection and rejects ambiguous legacy calls", async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session" });
    for (const input of [undefined, null, "pro", { idempotencyKey: "stable-purchase" }, [], { plan: "pro", idempotencyKey: "stable-purchase" },
      { kind: "subscription", plan: "free", idempotencyKey: "stable-purchase" },
      { kind: "subscription", plan: "pro", credits: 1000, idempotencyKey: "stable-purchase" },
      { kind: "credit_pack", credits: 1000, plan: "pro", idempotencyKey: "stable-purchase" },
      ...[0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1000"].map(credits => ({ kind: "credit_pack", credits, idempotencyKey: "stable-purchase" })),
    ]) {
      await expect(client.createCheckout(input as any)).rejects.toMatchObject({ code: "invalid_checkout_input" });
    }
    expect(calls).toHaveLength(0);
  });

  test("no string/default call can silently start a new purchase", async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session" });
    await expect((client.createCheckout as any)()).rejects.toMatchObject({ code: "invalid_checkout_input" });
    expect(calls).toHaveLength(0);
  });

  test("checkout and wallet require owner-session authentication", async () => {
    const { client, calls } = fixture();
    client.setApiKey("synthetic-api-key");
    await expect(client.createCheckout({ kind: "subscription", plan: "pro", idempotencyKey: "stable-purchase" })).rejects.toThrow("session token");
    await expect(client.topUpWallet({ amountCents: 1000, idempotencyKey: "stable-wallet" })).rejects.toThrow("session token");
    expect(calls).toHaveLength(0);
  });
});

for (const operation of ["checkout", "wallet"] as const) {
  const invoke = (client: MaileryClient, extra: Record<string, unknown>) => operation === "checkout"
    ? client.createCheckout({ kind: "subscription", plan: "pro", idempotencyKey: "stable-purchase", ...extra } as any)
    : client.topUpWallet({ amountCents: 1000, idempotencyKey: "stable-wallet", ...extra } as any);

  test(`${operation} rejects every country declaration including undefined before HTTP`, async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session" });
    for (const field of ["billingCountry", "residenceCountry", "countryPolicyVersion"]) {
      for (const value of ["US", "historical-version", "", null, undefined]) {
        await expect(invoke(client, { [field]: value })).rejects.toMatchObject({ code: "checkout_country_declaration_not_supported" });
      }
    }
    expect(calls).toHaveLength(0);
  });

  test(`${operation} requires a caller key with trimmed length 8–200`, async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session" });
    for (const idempotencyKey of [undefined, null, 12345678, "", "        ", "1234567", " 1234567 ", "a".repeat(201), "abcd\nefgh"]) {
      await expect(invoke(client, { idempotencyKey })).rejects.toMatchObject({ code: "invalid_idempotency_key" });
    }
    expect(calls).toHaveLength(0);
    for (const idempotencyKey of [" 12345678 ", " a".padEnd(201, "a") + " "]) {
      await invoke(client, { idempotencyKey });
      expect(calls.at(-1)!.key).toBe(idempotencyKey.trim());
    }
  });

  test(`${operation} preserves the same key and exact body on transport and response retries`, async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session", retries: 2, respond: attempt => {
      if (attempt === 1) throw new Error("synthetic lost response");
      if (attempt === 2) return Response.json({ error: { message: "temporarily unavailable" } }, { status: 503 });
      return Response.json({ url: "https://checkout.example.test/original" });
    } });
    await invoke(client, { idempotencyKey: "  caller-stable-purchase  " });
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]).toEqual(calls[0]);
    expect(calls[0]!.key).toBe("caller-stable-purchase");
    expect(calls[0]!.body).not.toHaveProperty("idempotencyKey");
  });

  test(`${operation} propagates uncertain outcomes without a new request or new key`, async () => {
    const { client, calls } = fixture({ sessionToken: "synthetic-session", retries: 2, respond: () => Response.json({ error: { code: "checkout_outcome_ambiguous", message: "retain original key" } }, { status: 409 }) });
    await expect(invoke(client, {})).rejects.toMatchObject({ status: 409, code: "checkout_outcome_ambiguous" });
    expect(calls).toHaveLength(1);
  });
}

test("wallet sends only an explicit bounded amount and stable key", async () => {
  const { client, calls } = fixture({ sessionToken: "synthetic-session" });
  await client.topUpWallet({ amountCents: 1000, idempotencyKey: "stable-wallet" });
  expect(calls).toEqual([{ url: "https://mailery.test/api/v1/billing/wallet/topup", method: "POST", auth: "Bearer synthetic-session", key: "stable-wallet", body: { amountCents: 1000 } }]);
  for (const amountCents of [999, 100001, 1000.1, NaN, Infinity, "1000"]) {
    await expect(client.topUpWallet({ amountCents, idempotencyKey: "stable-wallet" } as any)).rejects.toMatchObject({ code: "invalid_wallet_amount" });
  }
  expect(calls).toHaveLength(1);
});
