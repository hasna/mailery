# Mailery SDK internals

Zero-dependency TypeScript client for the [mailery.co](https://mailery.co)
`/api/v1` — **email identity for agents**. One import gives an agent (or the human
deploying it) a typed client for the full CLI surface: sign up, log in, mint
scoped API keys, subscribe, send and read real email, manage domains, and file
feedback.

- **Zero runtime dependencies.** Runs anywhere a WHATWG `fetch` exists — Bun,
  Node 18+, Deno, browsers, edge runtimes.
- **Injectable `fetch`.** Point it at the global `fetch`, a custom transport, or
  an in-process server's `app.fetch` for contract tests.
- **Contract-frozen.** Every route the SDK calls is asserted against the
  server's `docs/openapi.json` by a drift test, so the SDK, CLI, and server
  cannot silently diverge.

Internal workspace SDK used to build the public `@hasna/mailery/sdk`
subpath. The server package it talks to is private and not a public install
target.

## Install

```sh
npm install @hasna/mailery
```

This is a project dependency. Use a separate global installation only when the
`mailery` CLI/MCP executable is needed.

## Usage

```ts
import { MaileryClient } from "@hasna/mailery/sdk";

const mailery = new MaileryClient({ baseUrl: "https://mailery.co" });

// 1. Bootstrap: sign up (or log in) — the session token is cached on the client.
const terms = await mailery.getCurrentTerms();
// Show terms.url and terms.version to the customer. Leave acceptance unselected.
// Continue only after their explicit acceptance of this exact version.
await mailery.signup({ email: "agent@example.com", password: "<password>", acceptedTerms: true, termsVersion: terms.version });

// 2. Mint a scoped API key for daily use.
const { key } = await mailery.createKey({ name: "agent", scopes: ["mail_read", "mail_write"] });

// 3. Choose a paid plan and retain its stable key for this purchase.
const checkoutUrl = await mailery.createCheckout({
  kind: "subscription", plan: "pro", idempotencyKey: "my-pro-purchase-001",
}); // paid tier: "pro" or "scale"
// Give checkoutUrl to the customer to complete payment on the hosted page.
// Wait only after their payment action.
await mailery.waitForEntitlement({ timeoutMs: 120_000 });

// 4. Run daily on the API key.
const agent = new MaileryClient({ baseUrl: "https://mailery.co", apiKey: key });
await agent.send({ mailboxId: "mb_…", to: ["hi@partner.dev"], subject: "hello", text: "from an agent" });
const inbox = await agent.listInbox({ group: "inbox", limit: 20 });
```

### Constructor options

| Option         | Type                                             | Notes                                                        |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| `baseUrl`      | `string` (required)                              | API origin, e.g. `https://mailery.co`. Trailing `/` trimmed. |
| `apiKey`       | `string?`                                        | Tenant API key for the daily surface.                        |
| `sessionToken` | `string?`                                        | Owner session token for owner-only routes (keys, checkout).  |
| `fetch`        | `(input, init?) => Promise<Response>`            | Injectable fetch; defaults to the global `fetch`.            |
| `timeoutMs`    | `number?` (default `20000`)                      | Per-request timeout.                                         |
| `retries`      | `number?` (default `1`)                          | Retries on 408/429/5xx and network errors.                   |
| `sleep`        | `(ms) => Promise<void>`                          | Injectable sleep for deterministic retry/poll tests.         |

Auth routing is automatic: owner-only routes use `sessionToken`; the daily
surface uses `apiKey` (falling back to `sessionToken`). A missing credential
raises `MaileryAuthRequiredError` before any request is made.

## Surface

`health` · `getCurrentTerms` / `getTermsVersion` / `acceptTerms` · `signup` / `login` / `logout` / `me` · `createKey` / `listKeys` /
`revokeKey` / `revokeAllKeys` · `getCheckoutCountryPolicy` / `createCheckout` / `getBillingStatus` /
`getUsage` / `waitForEntitlement` · `send` / `listInbox` / `getMessage` ·
`searchDomains` / `listDomains` / `getDomainStatus` / `purchaseDomain` ·
`listWebhooks` / `createWebhook` / `getWebhook` / `updateWebhook` /
`deleteWebhook` / `rotateWebhookSecret` / `testWebhook` /
`listWebhookDeliveries` / `redeliverWebhook` (plus the receiver-side
`verifyWebhookSignature` / `parseWebhookEvent` helpers on WebCrypto) ·
`submitFeedback` / `listFeedback`.

### Containment-gated surface

- **`purchaseDomain()`**, domain renewals and new wallet funding are disabled at paid opening. The server returns `domain_sales_disabled` or `wallet_funding_disabled`. Supported existing request replay and reconciliation remain available. Connect a domain you already own instead.
- **`revokeAllKeys()`** is live (`POST /api/v1/keys/revoke-all`, pivot D-3) — the
  password-authenticated break-glass path that revokes every API key.

## Errors

All failures throw a `MaileryError` (`status`, `code`, `retryable`, `details`).
Subclasses: `MaileryAuthRequiredError` (missing credential, no request made),
`MaileryTimeoutError` (`waitForEntitlement` deadline), and
`NotYetAvailableError` (route not shipped yet).

Checkout requires a caller-supplied stable purchase key, 8–200 printable ASCII characters after trimming. Keep that key and the exact plan or credit-pack selection after a timeout or uncertain outcome; the client reuses them on retries. A deliberate separate purchase needs a new key. A new CLI subscription in JSON mode or with piped output returns the checkout URL immediately. After payment, `mailery subscribe pro --resume --json` waits for the current Pro subscription to become active. SDK callers can inspect the current subscription in `getBillingStatus()`.

## Direct checkout and retries

An authenticated user session is required. Choose an explicit `pro` or `scale` subscription or a positive integer send-credit pack. `createCheckout()` sends `checkoutProtocol: "stripe-direct-v1"` and returns the hosted payment URL. The SDK does not collect billing or residence country; billing details are collected on the payment page.

```ts
import type { CreateCheckoutInput } from "@hasna/mailery/sdk";

const purchase: CreateCheckoutInput = {
  kind: "subscription",
  plan: "pro",
  idempotencyKey: "my-pro-purchase-001",
};
const checkoutUrl = await mailery.createCheckout(purchase);

// A separate purchase, with its own persisted key:
const creditPackUrl = await mailery.createCheckout({
  kind: "credit_pack", credits: 1000, idempotencyKey: "my-credit-purchase-001",
});
```

Keep the complete original selection and key on every retry. Keys are trimmed and must contain 8–200 printable ASCII characters. Missing keys, unsupported selections, country declaration fields, and legacy string/default calls fail before HTTP. A timeout or `checkout_outcome_ambiguous` never warrants a new key for the same purchase.

`topUpWallet()` takes only `amountCents` (an integer from 1000 to 100000) and a stable `idempotencyKey`. New wallet funding remains disabled (`wallet_funding_disabled`); supported existing exact request replay remains available. It does not collect country declarations.

MCP exposes 32 tools, including `create_checkout` with the same explicit purchase selection and key. Account Terms remain separate: MCP clients read `get_terms` and obtain explicit acceptance before `signup` or `accept_terms`.

## Terms receipt client metadata

Terms acceptance remains an explicit, separate action after reading the exact Terms version. Signup and acceptance send paired `X-Mailery-Client-Name` and `X-Mailery-Client-Version` headers. The SDK defaults to `mailery-sdk`, the CLI to `mailery-cli`, and MCP to `mailery-mcp`, each with its shipped version. SDK `clientDeclaration: { name, version }` overrides the declaration, and `clientDeclaration: null` omits both headers. Names are 1–64 ASCII characters matching `^[A-Za-z0-9](?:[A-Za-z0-9._ /+-]{0,62}[A-Za-z0-9._/+-])?$`. Versions are 1–32 ASCII characters matching `^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$`. Leading or trailing whitespace is invalid in either value. Partial or malformed declarations return HTTP 400. Held publication returns HTTP 503 first.

Acceptance receipts add `client: { declaration, name, version }`. `declared` preserves the received pair, `undeclared` records omitted headers with null values, and historical receipts with no recorded metadata use `unrecorded`. This technical declaration does not establish that a human read the Terms.

Show the exact Terms link and version to the person. Run `mailery terms --accept <exact-version>` or MCP `accept_terms` only after an explicit yes from the person or an agent they authorized. Never select a default/latest version. The server refuses a version that is not currently published. CLI signup JSON includes `data.terms` on success and `error.terms` on any failure after successful discovery. Object-valued error details also retain `details.terms`; unrelated detail fields and non-object details are preserved. MCP signup includes `terms` after discovery. A version-race error (`terms_version_changed`, HTTP 409) supplies newer authoritative Terms: both clients prefer that server version and resolve its URL against the configured API base, including the copy in server error details. Other later errors retain the successful preflight URL and exact version. A failed Terms preflight adds no discovery fields. Neither client fetches Terms again after signup. `mailery terms --json` and MCP `get_terms` expose `url` and `version` directly in their discovery result. SDK method response shapes are unchanged.

## Historical order compatibility

For an existing historical order, `getCheckoutOrder(orderId)` requests `stripe-terms-v1` and returns `paymentTerms` as pending intent. Reading it never accepts Terms. `confirmCheckoutOrder()` continues that order using its exact protocol/version and stable confirmation key. Neither method is part of new direct checkout. `getCheckoutCountryPolicy()` remains a passive historical metadata read and is not a checkout prerequisite.

```ts
const order = await mailery.getCheckoutOrder(orderId);
if (order.paymentTerms) {
  const stripeUrl = await mailery.confirmCheckoutOrder(order.orderId, {
    language: "en",
    checkoutProtocol: order.paymentTerms.protocol,
    checkoutTermsVersion: order.paymentTerms.version,
    idempotencyKey: "my-order-confirmation-001",
  });
  // Give stripeUrl to the customer. Required Terms acceptance happens on the payment page
  // and applies only when payment succeeds. Keep the exact input for retries.
}
```

Historical `CheckoutConsentInput` remains available only for server-enforced replay of fulfilled historical orders. MCP confirmation of an existing order requires the exact protocol and version and refuses the old choice fields.
