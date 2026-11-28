# mailery

> Paid opening sells plans and send-credit packs only. Wallet add-funds, domains buy, domains setup --buy and domain renewals refuse new sales. The server returns wallet_funding_disabled or domain_sales_disabled. Existing request replay and purchase reconciliation remain supported. Connect a domain you already own with domains setup without --buy.

**Email identity for agents.** One npm package — CLI, MCP server, and SDK — gives an agent
a managed, deliverable email identity: signup, subscribe, connect a domain, send, and
receive. Every command is a thin call to the mailery.co API; there is **no local
server, no self-host mode, ever**.

Two steps intentionally happen in a browser — everything else is terminal-only: a
one-time **email-verification** click (confirm it from the terminal with
`mailery verify`) and the **hosted payment page** for `subscribe` or `billing buy-credits`.

**The Free plan is real and needs no subscription**: every verified account gets
1 agent identity on a shared subdomain and **3,000 emails/mo** — signup →
verify → `keys create` → `mailboxes create` → `send` all work in the first
minutes, no card. Paid plans add **custom domains**, more mailboxes, per-domain
DMARC reports & policy management, and higher limits. On the paid path, *your
own domain* can be connected after subscribing. New domain sales and wallet funding are disabled at paid opening; use a domain you already own.

- CLI **and** MCP server in one binary (`mailery` and `mailery mcp`).
- Agent-first UX: non-interactive flags for everything, a `--json` envelope on
  every command, meaningful exit codes, and errors that tell you the next command.
- Public client package; every secret stays server-side.

## Install the CLI and MCP executable

```sh
npm i -g @hasna/mailery     # or: bun add -g @hasna/mailery
mailery --help
```

## Install the SDK in a project

Global installation only exposes the executable; it does not add an importable
project dependency. Install the same package locally before using the SDK
subpath:

```sh
npm install @hasna/mailery
```

```ts
import { MaileryClient } from "@hasna/mailery/sdk";
```

Requires Node 18+ (or Bun). The hosted API is the default
(`https://mailery.co`); tests can point at a different API origin with
`MAILERY_BASE_URL`.

## Quickstart — Free plan (signup → verify → key → shared mailbox → send)

No subscription, no card. The Free plan is 1 mailbox on the shared subdomain
(`shared_domain` in `GET /api/v1`, e.g. `agents.mailery.co`),
3,000 emails/mo, 0 custom domains.

```sh
# 1. create an account — session token is printed ONCE (store it securely)
mailery terms --json
# Read the returned Terms link and version. Only after explicitly accepting:
mailery signup --email you@example.com --password '<password>' --accept-terms '<exact-version>' --json
# Store the returned token:
export MAILERY_SESSION_TOKEN='sess_...'

# 2. verify your email — signup emails a one-time link; open it once in a browser
#    (it lands on a plain confirmation page). Confirm from the terminal any time with
#    `mailery verify` (add --resend to re-issue the link). In production,
#    verification is required before you can mint keys or subscribe.
#
#    AGENTS: skip the manual status check and use `--poll`. It waits (bounded)
#    for that single human click, then prints a fresh session token:
mailery verify --poll --json
# -> {"ok":true,"data":{"verified":true,"token":"sess_..."}}
# Store it: export MAILERY_SESSION_TOKEN='sess_...'
# Defaults: --timeout 600s (max 1800), --interval 15s (keep >= 15s: the server
# rate-limits polling at 5/min/IP).

# 3. mint an API key — no subscribe needed; printed ONCE (store it securely)
mailery keys create --scopes full --json
# Store the returned key:
export MAILERY_API_KEY='ml_...'

# 4. your free identity: one mailbox on the shared subdomain
mailery mailboxes create yourbot@agents.mailery.co --json

# 5. send (metered: 3,000/mo on the Free plan) and receive
mailery send --from yourbot@agents.mailery.co --to human@example.com --subject "hi" --text "sent by an agent"
mailery inbox --json
mailery inbox --watch          # stream new messages as they arrive
mailery inbox --thread-id <id> # list one conversation; also works with --watch
mailery read <message-id> --json
```

## Upgrade path — your own domain (subscribe → connect → send)

Custom domains, more mailboxes, per-domain DMARC reports & policy management,
and higher send limits are paid-tier features (`pro` / `scale`).

```sh
# 1. Choose pro or scale and retain this explicit key for this purchase.
#    The returned URL goes directly to the hosted payment page.
#    In a human interactive terminal, opens/shows the URL, then waits for pro.
#    JSON or headless use returns the URL immediately without polling.
#    --no-wait also skips polling in an interactive terminal.
mailery subscribe pro --idempotency-key 'my-pro-purchase-001'

# 2. Connect a domain you already own and publish the returned DNS records.
#    Consent flags are required for inbound MX changes.
mailery domains setup agent-mail.com --address bot --inbound --mx-migration-consent --json
mailery domains verify <id>
mailery domains enable-outbound <id>
# Enable receiving once its DNS is ready:
mailery domains enable-inbound <id>

# 3. --address above only plans the address; create the mailbox, then send.
mailery mailboxes create bot@agent-mail.com --json
mailery send --from bot@agent-mail.com --to human@example.com --subject "hi" --text "sent by an agent"
```

`domains dns <id>` lists the records and which are verified; `domains disable <id>`
pauses a domain and the enable verbs lift that pause again (a restriction Mailery
imposed returns `domain_restricted` instead). Re-running `domains setup` on a
domain that already sends re-plans it and pauses sending until `verify` and
`enable-outbound` are run again. Every verb also takes `--json`.

New wallet funding, domain purchases and renewals remain disabled at paid opening.
Use `mailery billing wallet` to read an existing balance and `mailery domains status`
to inspect an existing domain. These restrictions do not block connecting a domain
you already own without `--buy`.

## Terms and paid checkout

Read `mailery terms --json` before signup. Pass `--accept-terms <exact-version>` only after the customer explicitly accepts that version. An existing tenant owner can record acceptance with `mailery terms --accept <exact-version>`.

Choose a paid plan or send-credit pack and provide a stable purchase key. The URL goes directly to the hosted payment page. The CLI has no billing-country or residence-country prompts or flags; the payment page collects billing details.

```sh
mailery subscribe pro --idempotency-key 'my-pro-purchase-001' --json
mailery subscribe scale --idempotency-key 'my-scale-purchase-001' --json
mailery billing buy-credits 1000 --idempotency-key 'my-credit-purchase-001' --json
```

Checkout requires a caller-supplied stable purchase key, 8–200 printable ASCII characters after trimming. Keep that key and the exact plan or credit-pack selection after a timeout or uncertain outcome; the client reuses them on retries. A deliberate separate purchase needs a new key. A fresh JSON or headless subscription command immediately returns the payment URL (`checkout_url`, `waited: false`) and makes no status request. Human interactive use opens/shows that URL and then polls; `--no-wait` skips that polling. Use `mailery subscribe pro --resume` (also supported with `--json`) to poll only, without creating or opening another payment page. It succeeds only when the newest subscription is the requested plan, active or trialing, with a future period end or no period end. Credits and other plans do not establish that subscription. `getBillingStatus()` reads the full account overview.

New wallet funding stays disabled (`wallet_funding_disabled`). `billing add-funds` accepts only an amount, explicit confirmation and a stable key for supported existing request replay; it does not collect country declarations.

### Historical order compatibility

For an existing order only, use `mailery billing order <order-id> --json`. Its `paymentTerms` is pending intent, not acceptance. Continue with the exact protocol and version returned for that historical order:

```sh
mailery billing confirm-order <order-id> --language en --checkout-protocol stripe-terms-v1 --checkout-terms-version <exact-returned-version> --idempotency-key 'my-order-confirmation-001' --json
```

These commands are not part of new checkout. Any required payment Terms acceptance happens on the hosted payment page and applies only when payment succeeds. `billing countries` remains a passive historical policy read, not a payment prerequisite.

## Authentication model

**Credentials are NEVER stored in config files.** All authentication happens through
environment variables for security.

1. `signup` / `login` (email + password) → a **session token**, printed ONCE.
   Store it securely: `export MAILERY_SESSION_TOKEN='sess_...'` or use a secret manager.
2. `keys create --scopes …` mints a scoped **API key**, printed ONCE.
   Store it securely: `export MAILERY_API_KEY='ml_...'` or use a secret manager.
3. `keys revoke --all` is the **break-glass** escape hatch: it revokes every API
   key and works with password auth alone —
   `mailery keys revoke --all --email you@example.com --password '…'` — even
   when no usable key or session is in the environment.

Remote client configuration remains environment-only: `MAILERY_API_KEY`,
`MAILERY_SESSION_TOKEN`, and `MAILERY_BASE_URL`. Credentials, base URLs, email
context, cache, and mail data are never persisted. Client construction does
not inspect local files. Historical config files are left untouched.

## Display language

The changed paid commands support English and Romanian display text. Run
`mailery language ro` or `mailery language en` to save the display choice.
`mailery language` shows the effective display language, and `--json` returns
`{ "ok": true, "data": { "language": "ro" } }` for Romanian.

Command startup reads only the language preference at
`$HOME/.hasna/mailery/config/preferences.json`. `HASNA_HOME` overrides
`$HOME/.hasna`; `HASNA_CONFIG_HOME` overrides the config root, giving
`$HASNA_CONFIG_HOME/mailery/preferences.json`. These roots must be absolute.
The resolver follows the Hasna app config-root convention and does not read
credentials or legacy `MAILERY_CONFIG_DIR` files. The file contains only
`{ "language": "en" }` or `{ "language": "ro" }`; saves use an atomic replacement,
private file permissions and byte-for-byte readback. A malformed, unreadable,
or unverified saved preference is an explicit error before remote dispatch.
Missing preferences use the normal fallback without creating a file.

Display precedence is `MAILERY_LANGUAGE`, then the saved choice, then the first
nonempty `LC_ALL`, `LC_MESSAGES`, or `LANG`, then English. Unsupported languages
fall back to English. Saving a choice does not change an environment override.
Human numbers use the selected locale; JSON numbers and object keys remain
neutral. The existing `--language` options still select order review or
acknowledgement language sent to the API. They do not select or save the local
display language. Protocol identifiers, flags, object IDs, server-authored policy
text and status values are preserved as returned. Legacy commands outside the
changed paid surface retain their existing copy.

## Commands

| Command | What it does |
|---|---|
| `signup --email --password --accept-terms <version> [--name] [--invite-code]` | Create an account; returns session token (shown once) |
| `terms [--accept <version>]` | Read the exact Terms link/version. Explicit acceptance is an active tenant-owner operation. |
| `login --email --password` / `logout` | Session lifecycle (tokens in env, not stored) |
| `verify [--resend] [--poll]` | Check email-verification status from the terminal (email link is a one-time browser step). `--poll` waits for that click (default 10 min, max 30; `--email`, `--timeout`, `--interval`) and prints a fresh session token. Then continue with `mailery subscribe pro --idempotency-key <stable-purchase-key>`. |
| `whoami` | Current identity, tenant, auth scopes |
| `account export [--output <path>\|-] [--page-size <n>]` | Write a JSON export of the whole account (profile, mailboxes, labels, domains, key metadata, subscriptions, credits, every message with bodies and attachment metadata) to a file, or to stdout with `-`; session token only, never billing-gated |
| `account delete --password <pw> --confirm-email <email>` | Permanently delete the account and everything in it (irreversible); refuses unless the typed email matches the session identity, and while a subscription is still active |
| `keys create --scopes <csv> [--name]` | Mint an API key (shown once; store securely) |
| `keys list` / `keys revoke <id>` / `keys revoke --all` | Manage keys (revoke `--all` = break-glass) |
| `subscribe <pro\|scale> --idempotency-key <key> [--no-wait] [--json]` | Return the hosted payment URL immediately for JSON/headless use; human interactive use opens/shows it and polls the selected subscription unless `--no-wait` |
| `subscribe <pro\|scale> --resume [--json]` | Poll only for the selected newest active/trialing subscription with an unexpired or absent period end; never creates checkout |
| `billing buy-credits <credits> --idempotency-key <key>` | Open the hosted payment page for a send-credit pack |
| `billing order <order-id>` | Review an existing historical order and pending payment-page Terms intent |
| `billing confirm-order <order-id> --language <en\|ro> --checkout-protocol stripe-terms-v1 --checkout-terms-version <version> --idempotency-key <key>` | Continue a historical order to the hosted payment page without recording Terms acceptance |
| `billing countries` | Passive historical country-policy metadata; not required for new checkout |
| `billing status` / `usage` | Credit balance, inbound allowance/count/status/reset, prepaid wallet, plans, subscriptions, ledger |
| `billing wallet [--limit <n>]` | Prepaid wallet balance and recent wallet transactions (domains are charged to it) |
| `billing add-funds <dollars> --yes --idempotency-key <key>` | New wallet funding disabled at paid opening. Existing exact request replay only |
| `domains search <q>` | Domain availability |
| `domains buy <domain> [--yes --max-price-cents <cents> --currency <code>] --idempotency-key <key>` | New domain purchases disabled at paid opening; supported exact request replay only |
| `domains list` / `domains status <domain>` | Inspect domains |
| `domains add <domain> [--mailbox-id <id> --catch-all]` | Register a domain you already own as a lifecycle record; publishes nothing, changes no DNS |
| `domains setup <domain> [--address <local-part> --inbound --mx-migration-consent --dns-delegation-consent]` | Connect a domain you own and get the DNS records to publish. The MX record and nameservers change only with the explicit consent flags; `--address` only plans the mailbox address (create it with `mailboxes create`); `--buy` is disabled for new sales at paid opening |
| `domains dns <id>` | The DNS records Mailery needs for the domain and whether each one is verified yet |
| `domains verify <id>` | Re-check DNS and the mail identity after publishing records; refreshes readiness and prints the next step |
| `domains enable-inbound <id>` / `domains enable-outbound <id>` | Turn on receiving (provisions Mailery's inbound routing; the MX must be published) or sending once that axis is ready |
| `domains disable <id> [--reason <text>]` | Pause inbound and outbound and withdraw inbound routing; the enable verbs lift the pause (a restriction Mailery imposed returns `domain_restricted`) |
| `domains renew <id> --yes --idempotency-key <key> [--auto-renew on\|off]` | New domain renewals disabled at paid opening; supported exact request replay only |
| `domains auto-renew <id> on\|off` | Auto-renew opt-in; renews only when the wallet covers the quote, otherwise notifies. Charges nothing |
| `mailboxes create <addr> [--provider]` / `mailboxes list` | Manage mailboxes |
| `send (--from <addr> \| --mailbox <id>) --to <csv> [--subject --text --html …]` | Send hosted mail (`--from` resolves an address to your mailbox; body via flags or stdin) |
| `inbox [--watch]` / `read <id>` | Receive |
| `attachments download <messageId> [attachmentId] [--output <path>]` | List a message's attachments (omit the id) or download one (`--output -` streams raw bytes to stdout; default writes to the attachment's filename in the current directory) |
| `webhooks create <url> [--events <csv>] [--description]` | Register an HTTPS endpoint for signed events (secret shown once); webhooks-first, polling is the fallback |
| `webhooks list` / `get <id>` / `update <id> [--url --events --status]` / `delete <id>` | Manage endpoints (`--status active` re-enables a breaker-tripped one) |
| `suppressions list [--reason --email --limit --cursor]` | Addresses hosted send refuses (bounces and spam complaints) |
| `suppressions remove <id> [--confirm]` | Clear one suppression; `--confirm` is required for a spam complaint |
| `mailboxes delete <id> [--purge]` | Delete a mailbox; `--purge` also deletes the mail it holds |
| `webhooks rotate-secret <id>` / `test <id>` / `deliveries <id> [--status]` / `redeliver <id> <deliveryId>` | Rotate the signing secret, queue a test, inspect delivery history, re-queue an event |
| `feedback <message> [--kind --severity --url --tag]` | Product feedback |
| `mcp` | Run the stdio MCP server |

### Output & exit codes

Add `--json` to any command for a single machine-parseable envelope:

```json
{ "ok": true, "data": { /* result */ } }
{ "ok": false, "error": { "code": "billing_required", "message": "…", "status": 402, "hint": "…" } }
```

Exit codes: `0` success · `1` runtime/API error · `2` usage error.

## MCP server

```sh
mailery mcp        # JSON-RPC 2.0 over stdio (newline-delimited)
```

Register it with any MCP client:

```json
{ "mcpServers": { "mailery": { "command": "mailery", "args": ["mcp"],
  "env": { "MAILERY_API_KEY": "ml_…" } } } }
```

For checkout, supply `MAILERY_SESSION_TOKEN` from signup or login through the MCP process environment. An API key alone cannot open a payment page.

Tools (32): `create_checkout`, `get_checkout_order`, `confirm_checkout_order`, `get_terms`, `accept_terms`, `signup`, `send_email`, `send_email_batch`, `get_message_events`, `list_inbox`, `read_message`, `search_domains`, `get_domain_status`, `buy_domain`, `create_mailbox`, `list_mailboxes`, `update_message`, `list_changes`, `generate_digest`, `list_digests`, `get_billing_status`, `list_withdrawal_purchases`, `identify_purchase_withdrawal`, `confirm_purchase_withdrawal`, `get_purchase_withdrawal`, `get_checkout_country_policy`, `add_wallet_funds`, `create_webhook`, `list_webhooks`, `list_suppressions`, `test_webhook`, `submit_feedback`.

Use `create_checkout` with `{ "kind": "subscription", "plan": "pro", "idempotencyKey": "my-pro-purchase-001" }` or `{ "kind": "credit_pack", "credits": 1000, "idempotencyKey": "my-credit-purchase-001" }`. It requires a user session and returns the hosted payment URL. Supply exactly one selection: `plan` for a subscription, `credits` for a credit pack. No country declaration or order-confirmation tool is required for a new purchase.

Checkout requires a caller-supplied stable purchase key, 8–200 printable ASCII characters after trimming. Keep that key and the exact plan or credit-pack selection after a timeout or uncertain outcome; the client reuses them on retries. A deliberate separate purchase needs a new key. A fresh JSON or headless subscription command immediately returns the payment URL (`checkout_url`, `waited: false`) and makes no status request. Human interactive use opens/shows that URL and then polls; `--no-wait` skips that polling. Use `mailery subscribe pro --resume` (also supported with `--json`) to poll only, without creating or opening another payment page. It succeeds only when the newest subscription is the requested plan, active or trialing, with a future period end or no period end. Credits and other plans do not establish that subscription. `getBillingStatus()` reads the full account overview.


## License

Apache-2.0. Install and use the public package as `@hasna/mailery`.

### Password input

For automation, use `mailery signup --email <email> --password-stdin --accept-terms <version>` or `mailery login --email <email> --password-stdin`. Pipe the password from your secret manager to stdin so it does not appear in process arguments. Signup still requires explicit acceptance of the current Terms.

The CLI removes one trailing LF or CRLF line ending and preserves all other password whitespace. Empty input is refused before any request. The existing `--password <password>` option remains supported, but cannot be combined with `--password-stdin`.

## Terms receipt client metadata

Terms acceptance remains an explicit, separate action after reading the exact Terms version. Signup and acceptance send paired `X-Mailery-Client-Name` and `X-Mailery-Client-Version` headers. The SDK defaults to `mailery-sdk`, the CLI to `mailery-cli`, and MCP to `mailery-mcp`, each with its shipped version. SDK `clientDeclaration: { name, version }` overrides the declaration, and `clientDeclaration: null` omits both headers. Names are 1–64 ASCII characters matching `^[A-Za-z0-9](?:[A-Za-z0-9._ /+-]{0,62}[A-Za-z0-9._/+-])?$`. Versions are 1–32 ASCII characters matching `^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$`. Leading or trailing whitespace is invalid in either value. Partial or malformed declarations return HTTP 400. Held publication returns HTTP 503 first.

Acceptance receipts add `client: { declaration, name, version }`. `declared` preserves the received pair, `undeclared` records omitted headers with null values, and historical receipts with no recorded metadata use `unrecorded`. This technical declaration does not establish that a human read the Terms.

Show the exact Terms link and version to the person. Run `mailery terms --accept <exact-version>` or MCP `accept_terms` only after an explicit yes from the person or an agent they authorized. Never select a default/latest version. The server refuses a version that is not currently published. CLI signup JSON includes `data.terms` on success and `error.terms` on any failure after successful discovery. Object-valued error details also retain `details.terms`; unrelated detail fields and non-object details are preserved. MCP signup includes `terms` after discovery. A version-race error (`terms_version_changed`, HTTP 409) supplies newer authoritative Terms: both clients prefer that server version and resolve its URL against the configured API base, including the copy in server error details. Other later errors retain the successful preflight URL and exact version. A failed Terms preflight adds no discovery fields. Neither client fetches Terms again after signup. `mailery terms --json` and MCP `get_terms` expose `url` and `version` directly in their discovery result. SDK method response shapes are unchanged.
