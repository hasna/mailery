import { expect, test } from "bun:test";
import { runCli } from "../src/program.js";
import { argv, makeHarness, parseJsonOut } from "./support.js";

const env = { MAILERY_SESSION_TOKEN: "synthetic-session", MAILERY_BASE_URL: "http://127.0.0.1:9" };
const url = "https://stripe.test/selected-subscription";
const selected = { plan: "scale", status: "active", currentPeriodEnd: "2999-01-01T00:00:00.000Z" };

for (const mode of ["headless", "json", "json-tty", "environment-json-tty"] as const) {
  test(`subscribe regression: fresh ${mode} checkout hands back one URL without polling`, async () => {
    const h = makeHarness({
      env: { ...env, ...(mode === "environment-json-tty" ? { MAILERY_JSON: "1" } : {}) },
      interactive: mode.endsWith("tty"),
      route: call => {
        expect(call.method).toBe("POST");
        expect(call.path).toBe("/api/v1/billing/checkout");
        return { body: { url } };
      },
    });
    let opens = 0;
    h.deps.openBrowser = () => { opens++; };
    await runCli(argv("subscribe", "scale", "--idempotency-key", "stable-scale-purchase", ...(mode.startsWith("json") ? ["--json"] : [])), h.deps);
    expect(h.exitCode()).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(opens).toBe(0);
    expect(h.err()).toBe("");
    if (mode !== "headless") expect(parseJsonOut(h.out()).data).toEqual({ plan: "scale", checkout_url: url, waited: false });
    else expect(h.out()).toContain(url);
  });
}

test("subscribe regression: interactive human no-wait still opens and returns the URL", async () => {
  const h = makeHarness({ env, interactive: true, route: () => ({ body: { url } }) });
  const opens: string[] = [];
  h.deps.openBrowser = target => { opens.push(target); };
  await runCli(argv("subscribe", "scale", "--idempotency-key", "stable-scale-purchase", "--no-wait"), h.deps);
  expect(h.exitCode()).toBe(0);
  expect(h.calls).toHaveLength(1);
  expect(h.out()).toContain(url);
  expect(opens).toEqual([url]);
});

const refusals = [
  { name: "credits alone", subscriptions: [] },
  { name: "unrelated active plan", subscriptions: [{ ...selected, plan: "pro" }] },
  { name: "latest unrelated plan supersedes older active selected plan", subscriptions: [{ ...selected, plan: "pro" }, selected] },
  { name: "latest canceled row supersedes older active selected plan", subscriptions: [{ ...selected, status: "canceled" }, selected] },
  { name: "expired selected plan", subscriptions: [{ ...selected, currentPeriodEnd: "2000-01-01T00:00:00.000Z" }] },
  { name: "malformed end date", subscriptions: [{ ...selected, currentPeriodEnd: "not-a-date" }] },
  { name: "malformed future year-only date", subscriptions: [{ ...selected, currentPeriodEnd: "2999" }] },
  { name: "malformed date rollover", subscriptions: [{ ...selected, currentPeriodEnd: "2999-02-31T00:00:00.000Z" }] },
  { name: "malformed end date type", subscriptions: [{ ...selected, currentPeriodEnd: 9999999999999 }] },
  { name: "unpaid selected plan", subscriptions: [{ ...selected, status: "past_due" }] },
];
for (const { name, subscriptions } of refusals) {
  test(`subscribe regression: resume refuses ${name}`, async () => {
    const h = makeHarness({ env, route: () => ({ body: { balance: 20000, subscriptions } }) });
    await runCli(argv("subscribe", "scale", "--resume", "--timeout", "1", "--interval", "3", "--json"), h.deps);
    expect(h.exitCode()).toBe(1);
    const result = parseJsonOut(h.out());
    expect(result.data).toBeUndefined();
    expect(result.error).toMatchObject({ code: "entitlement_timeout", message: "scale subscription not active within 1s" });
    expect(h.calls.map(call => [call.method, call.path])).toEqual([["GET", "/api/v1/billing/overview"]]);
  });
}

for (const subscription of [selected, { ...selected, status: "trialing" }, { ...selected, currentPeriodEnd: null }, { plan: "scale", status: "active" }, { ...selected, currentPeriodEnd: "2999-01-01T02:00:00+02:00" }, { ...selected, currentPeriodEnd: "2999-01-01T02:00:00.123456789+02:00" }]) {
  test(`selected current ${subscription.status} subscription completes with end ${subscription.currentPeriodEnd}`, async () => {
    const h = makeHarness({ env, route: () => ({ body: { balance: 0, subscriptions: [subscription] } }) });
    await runCli(argv("subscribe", "scale", "--resume", "--json"), h.deps);
    expect(h.exitCode()).toBe(0);
    expect(parseJsonOut(h.out()).data).toMatchObject({ plan: "scale", subscription_active: true, entitled: true, waited: true, balance: 0 });
    expect(h.calls.map(call => call.method)).toEqual(["GET"]);
  });
}

test("subscribe regression: waiting for selected plan never creates another checkout", async () => {
  let polls = 0;
  const h = makeHarness({
    env, interactive: true,
    route: call => call.method === "POST" ? { body: { url } } : { body: { balance: 1000, subscriptions: [++polls === 1 ? { ...selected, plan: "pro" } : selected] } },
  });
  await runCli(argv("subscribe", "scale", "--idempotency-key", "stable-scale-purchase"), h.deps);
  expect(h.exitCode()).toBe(0);
  expect(polls).toBe(2);
  expect(h.calls.filter(call => call.method === "POST")).toHaveLength(1);
  expect(h.out()).toContain("scale subscription active. Credit balance: 1,000.");
});

for (const language of ["en", "ro"] as const) {
  test(`${language}: headless resume completion names the requested subscription separately from credits`, async () => {
    const h = makeHarness({ env: { ...env, MAILERY_LANGUAGE: language }, route: () => ({ body: { balance: 1234, subscriptions: [selected] } }) });
    await runCli(argv("subscribe", "scale", "--resume"), h.deps);
    expect(h.exitCode()).toBe(0);
    expect(h.out()).toContain(language === "en" ? "scale subscription active. Credit balance: 1,234." : "Abonamentul scale este activ. Soldul creditelor: 1.234.");
    expect(h.calls.map(call => call.method)).toEqual(["GET"]);
  });
}
