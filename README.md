# Mailery client

The public Apache-2.0 CLI, MCP server and SDK for [mailery.co](https://mailery.co). This source workspace builds the single public package `@hasna/mailery`.

```sh
bun add @hasna/mailery
```

Use the `mailery` executable or import `MaileryClient` from `@hasna/mailery/sdk`. The client calls the hosted HTTPS API; it does not run a local mail server or access a database/provider account.

- [CLI and MCP usage](packages/cli/README.md)
- [SDK usage](packages/sdk/README.md)
- [Public OpenAPI contract](docs/openapi.json)

## Development

Use Bun 1.3.14 and Node 22.14 or newer. Install the frozen workspace, then run all client checks:

```sh
bun install --frozen-lockfile
bun run publish:check
```

The checks cover source boundaries, types, CLI/MCP/SDK behavior, public API contract, real Node imports, clean packed-package installs and the positive tarball allowlist. The internal SDK workspace is bundled into `@hasna/mailery` and remains private to npm.

## Release

Only `.github/workflows/publish-npm.yml` publishes. It runs on GitHub-hosted runners in the protected `npm-publish` environment and uses npm provenance. Configure the npm trusted publisher for `hasna/mailery`, workflow `publish-npm.yml`, environment `npm-publish`. Protect the main branch and require release review before enabling publication. Before dispatching the workflow into `npm-publish`, the publisher must verify a GO recorded in project-linked Hasna Files from a distinct agent's review of the exact candidate in a fresh context in the publisher's native harness. The GO must bind the commit, tree, package, version, registry, access, distribution tag, workflow revision, and environment. The workflow refuses any other repository or branch.

For an initial package publication that needs bootstrap authentication, the optional protected environment secret `HASNA_NPM_BOOTSTRAP_TOKEN` supplies the approved npm organization credential. Remove it after the trusted publisher is established. Never commit credentials or `.npmrc` authentication settings.

A successful build or packed-file test does not establish publication. Verify the exact registry version's provenance and perform clean executable and SDK installs after publishing.

## 0.2.0

New purchases go directly to the hosted payment page through `stripe-direct-v1`. Choose a `pro` or `scale` subscription or a send-credit pack; supply an explicit stable purchase key. The client does not ask for billing or residence country; billing details are collected on the payment page.

```sh
mailery subscribe pro --idempotency-key 'my-pro-purchase-001' --json
mailery billing buy-credits 1000 --idempotency-key 'my-credit-purchase-001' --json
```

```ts
import { MaileryClient } from "@hasna/mailery/sdk";

const mailery = new MaileryClient({
  baseUrl: "https://mailery.co", sessionToken: process.env.MAILERY_SESSION_TOKEN,
});
const checkoutUrl = await mailery.createCheckout({
  kind: "subscription", plan: "pro", idempotencyKey: "my-pro-purchase-001",
});
```

MCP exposes 32 tools, including `create_checkout` with the same explicit selection and stable key. Checkout requires an authenticated user session. Give the returned URL to the buyer to complete payment.

Checkout requires a caller-supplied stable purchase key, 8–200 printable ASCII characters after trimming. Keep that key and the exact plan or credit-pack selection after a timeout or uncertain outcome; the client reuses them on retries. A deliberate separate purchase needs a new key. A new CLI subscription in JSON mode or with piped output returns the checkout URL immediately. After payment, `mailery subscribe pro --resume --json` waits for the current Pro subscription to become active. SDK callers can inspect the current subscription in `getBillingStatus()`. Free signup still requires explicit acceptance of the current Terms version.

Show the exact Terms link and version to the person. Run `mailery terms --accept <exact-version>` or MCP `accept_terms` only after an explicit yes from the person or an agent they authorized. Never select a default/latest version. The server refuses a version that is not currently published. CLI signup JSON includes `data.terms` on success and `error.terms` on any failure after successful discovery. Object-valued error details also retain `details.terms`; unrelated detail fields and non-object details are preserved. MCP signup includes `terms` after discovery. A version-race error (`terms_version_changed`, HTTP 409) supplies newer authoritative Terms: both clients prefer that server version and resolve its URL against the configured API base, including the copy in server error details. Other later errors retain the successful preflight URL and exact version. A failed Terms preflight adds no discovery fields. Neither client fetches Terms again after signup. `mailery terms --json` and MCP `get_terms` expose `url` and `version` directly in their discovery result. SDK method response shapes are unchanged.

Historical order compatibility is separate: `billing order` / `getCheckoutOrder()` and `billing confirm-order` / `confirmCheckoutOrder()` retain the exact `stripe-terms-v1` order protocol and version. They are not steps in new checkout. The country-policy read remains passive historical metadata. Legacy SDK string/default checkout calls and country declaration inputs are rejected before HTTP. New wallet funding remains disabled (`wallet_funding_disabled`); existing supported exact request replay remains available.

The changed paid CLI commands support English and Romanian display text. `mailery language en` or `mailery language ro` saves only a display preference. Authentication and API configuration remain environment-only. See the CLI README for config roots, override precedence and failure handling.
