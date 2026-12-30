# WhatsApp and MTN MoMo: tenant activation for the alpha

Status, 2026-12-30: the code and deployment wiring are done (B1 to B4, worker health, Compose, Railway and Kong). Both features are off by default. MoMo wallet setup, Connect WhatsApp and receiving a signed test message were checked against a local module. Nothing here has been run against a live tenant, Meta or MTN, so slices 3 and 5 are still to do.

## Outcome

For one Rwandan company in the current alpha:

1. **MoMo codes:** staff add a wallet in Settings. Invoices and the register show a code to dial, and staff record the payment.
2. **MoMo prompts:** staff send a payment request to a customer's phone. MTN's confirmation posts the payment.
3. **WhatsApp:** customer messages reach the CRM inbox. Staff review and send one reply or approved template, and see delivery status.

Stage 1 needs no MTN approval. Ship it first and do not hold it for the other two.

## Decisions

| Topic | Decision | Reason |
|---|---|---|
| WhatsApp route | Use `/v1/webhooks/whatsapp/meta` with `whatsapp-inbox-worker` | It has a durable inbox and reviewed sending, and the gateway already admits it. Leave the reports/groups route off for these numbers so events are not processed twice. |
| Meta app | One Lumière-owned app. Each tenant grants it access to their WhatsApp Business account | The API supports one app secret. |
| WhatsApp tokens | Keep `LUMIERE_WHATSAPP_ACCOUNT_TOKENS` for the alpha | It works for a few tenants. Adding or rotating a tenant needs an API and worker restart. |
| MoMo credentials | Tenant's own MTN keys, entered in Settings | They are already encrypted per wallet in PostgreSQL. |
| Payment server identity | API and payment worker share `STDB_SERVER_TOKEN` | A connection has one active principal and both processes write as it. Leave `STDB_PAYMENT_WORKER_TOKEN` unset; the worker guide's advice to use a separate token would break one of them. |

## Blockers in the code

### B1. Adding any MoMo wallet failed (fixed)

Running setup against a real module showed three separate faults, each enough to stop it:

- Two lookups compared an optional column with a value, which SpacetimeDB SQL rejects. Setup stopped at its first query.
- Enum values were sent as `Bank` or `DirectApi`; the module only accepts `bank` and `directApi`. The shared `to_unit_enum` helper now sends the accepted form.
- Four mobile-money operations are closed to ordinary sessions, but the routes called them as ordinary session operations.

The four operations now go through one dispatcher that acts as the signed-in user, checks their company, and accepts nothing else. The generic operations endpoint still refuses them.

Also changed: a setup that stopped partway can be finished by submitting it again. A failure to link the payment server to a wallet is now reported, and saving an API-mode wallet or choosing **Test connection** retries it.

### B2. MoMo wallets could not be upgraded or taken live from the UI (fixed)

Settings now has **Edit** on each wallet. It changes the name, holder, invoice display and mode, and accepts new API credentials. Going live also asks for MTN's approval reference, who approved it, where the sandbox test record is kept, and confirmation that the test passed.

- MTN's sandbox only takes EUR wallets and live collection only takes RWF. The form offers only the one that fits the wallet, and the API refuses the other.
- Live is offered only when the server reports it enabled. **Add wallet** no longer offers Live, because that form could never supply the approval details.
- A Manual wallet's phone number is now always checked as a Rwandan number. It was skipped when the environment was left at sandbox.

### B3. The WhatsApp server identity could not be registered (fixed)

Settings, Integrations now has **Connect WhatsApp**. It needs `integrations:write` and:

- checks the account's settings, and its IDs and credentials reference against the deployment enrollment;
- registers the API's own authenticated identity, never one supplied by the browser;
- lists everything still missing, and changes nothing until that list is empty;
- separately lists what is needed before sending.

Running it again is safe. Run it again after changing `STDB_SERVER_TOKEN`.

`update_whatsapp_verification_status` is also `Denied`. The recommended route does not check it, so it is not a blocker here; the reports route does.

### B4. One send flag, two meanings (fixed)

`LUMIERE_WHATSAPP_SEND_ENABLED` had to be `1` on the API and `true` on the web server. Both now accept either value. On the web server it controls the reports/groups route, so leave it unset there.

## Deployment

| Item | WhatsApp | MoMo prompts |
|---|---|---|
| Worker service | `whatsapp-inbox-worker` | `payment-integration-worker` |
| Compose | `--profile whatsapp` | `--profile momo` |
| Railway switch, default off | `RAILWAY_ENABLE_WHATSAPP` | `RAILWAY_ENABLE_MOMO` |
| Health | Port 8097, `/health` and `/health/ready` | Port 8096, `/health` and `/health/ready` |
| Optional release probe secret | `RAILWAY_WHATSAPP_WORKER_READINESS_URL` | `RAILWAY_PAYMENT_WORKER_READINESS_URL` |
| Migration, once | `whatsapp-inbox-worker --migrate` | `payment-integration-worker --migrate` with `LUMIERE_PAYMENT_WORKER_OPT_IN_MIGRATION=1` |
| Callback through Kong | `/v1/webhooks/whatsapp/meta` | `/v1/webhooks/payments/mtn-momo/{connection}/{token}`. Polling still confirms payments without it. |

The API and the worker need the same database, SpacetimeDB token, placement and provider settings. The Railway preflight checks that each selected feature has its settings on both. It cannot check that the two values match.

To turn one on in Railway: create the service in the EU region, set the variables below, run the migration, then set the switch as a GitHub Actions variable. The switch must stay off until the service exists, or the release stops at preflight.

Kong's access log hides the secret in the MoMo callback address. Its error log cannot be filtered and can show the address when the API is unreachable. Railway's own request logs are also outside our control. Rotate the wallet's callback if either may have been seen. A leaked address alone cannot confirm a payment, because the worker asks MTN for the status.

## Configuration

### Platform, once per environment

| Setting | Where | Value |
|---|---|---|
| `LUMIERE_WHATSAPP_META_ENABLED` | API, WhatsApp worker | `1` |
| `LUMIERE_WHATSAPP_GRAPH_VERSION` | API, WhatsApp worker | A supported `vN.N` |
| `LUMIERE_WHATSAPP_WEBHOOK_APP_SECRET` | API | Meta app secret |
| `LUMIERE_WHATSAPP_META_VERIFY_TOKEN` | API | Random; also entered in Meta |
| `LUMIERE_WHATSAPP_PERMITTED_RECIPIENTS` | API | Pilot numbers only, during testing |
| `LUMIERE_WHATSAPP_SEND_ENABLED` | API | Unset, then `1` after receiving works |
| `LUMIERE_MOMO_ENABLED` | API, payment worker | `1` for API mode; not needed for Manual |
| `LUMIERE_PAYMENT_CREDENTIAL_ENCRYPTION_KEY` | API, payment worker | Same 64-hex key; back it up |
| `LUMIERE_PUBLIC_API_BASE_URL` | API | Public HTTPS gateway URL |
| `LUMIERE_PAYMENT_WORKER_ENABLED` | Payment worker | `1` |
| `STDB_PAYMENT_WORKER_TOKEN` | Payment worker | Leave unset |
| `LUMIERE_MOMO_LIVE_COLLECTION_ENABLED` | API, payment worker | Unset until sandbox sign-off |

In Meta, set the callback to `https://<gateway>/v1/webhooks/whatsapp/meta` and subscribe to `messages`.

### Operator, per WhatsApp tenant

- Add an entry to `LUMIERE_WHATSAPP_ACCOUNT_TOKENS` on the API and worker: organization, account, business account, phone number ID, credentials reference and access token. IDs are strings.
- Add the sender to `LUMIERE_WHATSAPP_TIMEZONES`, for example `{"1:2":"Africa/Kigali"}` for organization 1, account 2.
- Restart both processes.

### Tenant checklist

**MoMo codes**

- [ ] RWF is an active currency.
- [ ] An administrator adds the MTN number or MoMoPay code in Manual mode, with the registered holder name.
- [ ] Enable it for the register if needed.
- [ ] Pay one small invoice from a real MTN phone. Check the name and amount, then record it.

**MoMo prompts**

- [ ] The tenant obtains MTN Collections access: subscription key, API user and API key.
- [ ] Sandbox passes. It uses EUR, so test it in a separate company.
- [ ] MTN approves the tenant for live collections.
- [ ] In the RWF wallet, choose **Edit**, switch to the MTN API, enter the credentials and approval details, then **Test connection**.
- [ ] Send one small real request and match it to MTN's statement.

**WhatsApp**

- [ ] The tenant has a Meta business portfolio, a WhatsApp Business account and a payment method.
- [ ] The number can be registered with the Cloud API. Check first whether staff still need it in the WhatsApp phone app.
- [ ] The tenant grants the Lumière app access to the account.
- [ ] Add the account in Settings with its company, IDs, webhooks enabled and `messages,message_status`. The credentials reference must match the enrollment exactly.
- [ ] Run **Connect WhatsApp** and fix anything it lists.
- [ ] Grant senders `operational_message:send` and read access to messages, contacts and consent. The role editor lists it under Customer messaging.
- [ ] Contacts have a verified WhatsApp or primary number, and recipients have opted in.
- [ ] Meta has approved any template needed outside the 24-hour reply window.

## Delivery order

| Slice | Work | Done when |
|---|---|---|
| 1 (done) | B1 | A Manual wallet can be added against a real module, and its code shows on an invoice and at the register |
| 2 (code done) | B3, B4, WhatsApp worker health, Compose and Railway wiring | A signed test message reaches the inbox; sending is off |
| 3 | Tenant WhatsApp pilot | Queue, review, send, delivery status and reply pass with one permitted number |
| 4 (code done) | B2, payment worker, Kong route, Compose and Railway wiring | One sandbox request is confirmed once and posted once, including after a worker restart |
| 5 | Tenant MoMo live pilot | One real payment matches MTN's statement |

Slices 2 and 4 still need their final check in a deployed environment. Slices 3 and 5 wait on Meta and MTN, so start both applications now.

## Turning it off

- **WhatsApp sending:** unset `LUMIERE_WHATSAPP_SEND_ENABLED`. Receiving continues. Never resend an attempt with an unknown result.
- **WhatsApp receiving:** unset `LUMIERE_WHATSAPP_META_ENABLED`. Keep the inbox tables.
- **MoMo prompts:** unset `LUMIERE_MOMO_LIVE_COLLECTION_ENABLED` to stop new live requests. Keep the worker running until pending requests settle.
- Manual wallets, dial codes and payment recording are unaffected.

## Not in this alpha

Self-service Meta signup, per-tenant WhatsApp token storage, WhatsApp groups, live payouts, Airtel Money and M-Pesa.
