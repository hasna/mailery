import { expect, test } from "bun:test";
import { buildProgram, runCli } from "../src/program.js";
import { argv, makeHarness, parseJsonOut, type FetchCall } from "./support.js";

const env = { MAILERY_SESSION_TOKEN: "synthetic-session", MAILERY_BASE_URL: "http://127.0.0.1:1" };
const selections = [
  { command: ["subscribe", "pro", "--no-wait"], body: { kind: "subscription", plan: "pro", checkoutProtocol: "stripe-direct-v1" } },
  { command: ["billing", "buy-credits", "1000"], body: { kind: "credit_pack", credits: 1000, checkoutProtocol: "stripe-direct-v1" } },
  { command: ["billing", "add-funds", "10", "--yes"], body: { amountCents: 1000 } },
];

for (const { command, body } of selections) {
  test(`${command.join(" ")}: retries keep one original request and stable header`, async () => {
    let first: FetchCall | undefined;
    let operations = 0;
    const make = () => makeHarness({ env, route: call => {
      expect(call.method).toBe("POST");
      if (!first) { first = call; operations++; }
      expect(call.body).toEqual(first.body);
      expect(call.headers["idempotency-key"]).toBe(first.headers["idempotency-key"]);
      return { body: { url: "https://stripe.test/original" } };
    } });
    for (let attempt = 0; attempt < 2; attempt++) {
      const h = make();
      await runCli(argv(...command, "--idempotency-key", "original-purchase-key", "--json"), h.deps);
      expect(h.exitCode()).toBe(0);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.body).toEqual(body);
      expect(h.calls[0]!.headers["idempotency-key"]).toBe("original-purchase-key");
      expect(h.err()).toBe("");
    }
    expect(operations).toBe(1);
  });

  test(`${command.join(" ")}: obsolete country/replay flags refuse before any request`, async () => {
    for (const args of [["--billing-country", "US"], ["--residence-country", "US"], ["--country-policy-version", "old-policy"], ["--replay-legacy"]]) {
      const h = makeHarness({ env });
      await runCli(argv(...command, "--idempotency-key", "original-purchase-key", ...args, "--json"), h.deps);
      expect(h.exitCode()).toBe(2);
      expect(parseJsonOut(h.out()).error?.code).toBe("cli_usage_error");
      expect(h.calls).toHaveLength(0);
    }
  });
}

test("paid command help offers no product country declaration or historical replay flags", () => {
  const program = buildProgram(makeHarness({ env }).deps);
  const billing = program.commands.find(command => command.name() === "billing")!;
  for (const command of [program.commands.find(command => command.name() === "subscribe")!, ...billing.commands.filter(command => ["buy-credits", "add-funds"].includes(command.name()))]) {
    expect(command.helpInformation()).not.toMatch(/--(?:billing-country|residence-country|country-policy-version|replay-legacy)/);
  }
});

for (const command of [["subscribe", "pro", "--no-wait"], ["billing", "buy-credits", "1000"]]) {
  test(`${command.join(" ")}: requires an explicit bounded stable key without I/O`, async () => {
    for (const key of [undefined, "", "short", "x".repeat(201), "key-with\nnewline", "clé-synthétique"]) {
      const h = makeHarness({ env });
      await runCli(argv(...command, ...(key === undefined ? [] : ["--idempotency-key", key]), "--json"), h.deps);
      expect(h.exitCode()).not.toBe(0);
      expect(parseJsonOut(h.out()).error?.code).toBe("idempotency_key_required");
      expect(h.calls).toHaveLength(0);
    }
  });
  test(`${command.join(" ")}: accepts both key length boundaries`, async () => {
    for (const key of ["x".repeat(8), "x".repeat(200)]) {
      const h = makeHarness({ env, route: () => ({ body: { url: "https://stripe.test/direct" } }) });
      await runCli(argv(...command, "--idempotency-key", key, "--json"), h.deps);
      expect(h.exitCode()).toBe(0);
      expect(h.calls[0]!.headers["idempotency-key"]).toBe(key);
    }
  });
}

test("invalid plan or credit selection refuses locally", async () => {
  for (const command of [["subscribe", "starter", "--no-wait"], ...["0", "-1", "1.5", "not-a-pack", "9007199254740992"].map(value => ["billing", "buy-credits", value])]) {
    const h = makeHarness({ env });
    await runCli(argv(...command, "--idempotency-key", "stable-purchase-key", "--json"), h.deps);
    expect(h.exitCode()).not.toBe(0);
    expect(h.calls).toHaveLength(0);
  }
});

test("direct checkout requires the owner session before network I/O", async () => {
  const h = makeHarness({ env: { MAILERY_API_KEY: "synthetic-key" } });
  await runCli(argv("billing", "buy-credits", "1000", "--idempotency-key", "stable-purchase-key", "--json"), h.deps);
  expect(parseJsonOut(h.out()).error?.code).toBe("unauthorized");
  expect(h.calls).toHaveLength(0);
});

test("credit purchase preserves server refusal and never opens a browser", async () => {
  const h = makeHarness({ env, interactive: true, route: () => ({ status: 409, body: { error: { code: "checkout_unavailable", message: "Checkout is unavailable" } } }) });
  let opened = 0;
  h.deps.openBrowser = () => { opened++; };
  await runCli(argv("billing", "buy-credits", "1000", "--idempotency-key", "stable-purchase-key", "--json"), h.deps);
  expect(parseJsonOut(h.out()).error?.code).toBe("checkout_unavailable");
  expect(opened).toBe(0);
  expect(h.calls).toHaveLength(1);
});

test("credit purchase opens exactly the returned hosted URL only in interactive mode", async () => {
  for (const interactive of [false, true]) {
    const h = makeHarness({ env, interactive, route: () => ({ body: { url: "https://stripe.test/credit-pack" } }) });
    const opened: string[] = [];
    h.deps.openBrowser = url => { opened.push(url); };
    await runCli(argv("billing", "buy-credits", "1000", "--idempotency-key", "stable-purchase-key", "--json"), h.deps);
    expect(parseJsonOut(h.out()).data).toEqual({ credits: 1000, checkout_url: "https://stripe.test/credit-pack" });
    expect(opened).toEqual(interactive ? ["https://stripe.test/credit-pack"] : []);
    expect(h.calls).toHaveLength(1);
  }
});

test("an uncertain first result can be retried with the same purchase key and selection", async () => {
  const retained: FetchCall[] = [];
  for (const attempt of [0, 1]) {
    const h = makeHarness({ env, route: call => {
      retained.push(call);
      return attempt === 0
        ? { status: 409, body: { error: { code: "checkout_in_progress", message: "Retry the original request" } } }
        : { body: { url: "https://stripe.test/original" } };
    } });
    await runCli(argv("subscribe", "pro", "--no-wait", "--idempotency-key", "uncertain-purchase-key", "--json"), h.deps);
    expect(h.exitCode()).toBe(attempt === 0 ? 1 : 0);
  }
  expect(retained).toHaveLength(2);
  expect(retained[1]!.body).toEqual(retained[0]!.body);
  expect(retained[1]!.headers["idempotency-key"]).toBe(retained[0]!.headers["idempotency-key"]);
});

test("changing a selection under the same key preserves the server's conflict", async () => {
  let retained: string | undefined;
  let operations = 0;
  for (const plan of ["pro", "scale"]) {
    const h = makeHarness({ env, route: call => {
      const body = JSON.stringify(call.body);
      if (retained !== undefined && retained !== body) return { status: 409, body: { error: { code: "idempotency_key_conflict", message: "Original purchase differs" } } };
      retained = body; operations++;
      return { body: { url: "https://stripe.test/original" } };
    } });
    await runCli(argv("subscribe", plan, "--no-wait", "--idempotency-key", "one-purchase-key", "--json"), h.deps);
    expect(h.exitCode()).toBe(plan === "pro" ? 0 : 1);
    if (plan === "scale") expect(parseJsonOut(h.out()).error?.code).toBe("idempotency_key_conflict");
  }
  expect(operations).toBe(1);
});

test("historical orders remain readable without creating checkout or accepting Terms", async () => {
  const h = makeHarness({ env, route: () => ({ body: { id: "original-order", status: "pending" } }) });
  await runCli(argv("billing", "order", "original-order", "--json"), h.deps);
  expect(h.exitCode()).toBe(0);
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]!.method).toBe("GET");
  expect(h.calls[0]!.path).toBe("/api/v1/billing/checkout/original-order");
  expect(h.calls[0]!.body).toBeUndefined();
});


test("resume refuses all checkout creation options, including an empty key", async () => {
  for (const args of [["--no-wait"], ["--idempotency-key", ""], ["--idempotency-key", "stable-purchase-key"]]) {
    const h = makeHarness({ env });
    await runCli(argv("subscribe", "pro", "--resume", ...args, "--json"), h.deps);
    expect(parseJsonOut(h.out()).error?.code).toBe("cli_usage_error");
    expect(h.calls).toHaveLength(0);
  }
});


test("checkout keys trim surrounding whitespace consistently with the SDK", async () => {
  for (const command of [["subscribe", "pro", "--no-wait"], ["billing", "buy-credits", "1000"], ["billing", "add-funds", "10", "--yes"]]) {
    const h = makeHarness({ env, route: () => ({ body: { url: "https://stripe.test/original" } }) });
    await runCli(argv(...command, "--idempotency-key", "  stable-purchase-key  ", "--json"), h.deps);
    expect(h.exitCode()).toBe(0);
    expect(h.calls[0]!.headers["idempotency-key"]).toBe("stable-purchase-key");
  }
});
