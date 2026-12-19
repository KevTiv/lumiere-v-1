# Symbolic Expense Review — Independent Capability Review & External Client Interoperability Package

**Status:** Unmounted / Public Exposure Disabled (Gate Pending Independent Security, Privacy, and Platform Sign-Off)
**Target Branch:** `codex/symbolic-expense-continuation` (PR #594)
**Pinned Public Tool Contract:** `api-server/src/reports/symbolic/mcp/public-tool-v1.json` (`lumiere_propose_expense_review`)
**Pinned Protocol Revision:** MCP Streamable HTTP `2025-11-25` (stateless JSON subset)

---

## 1. Executive Summary & Deployment Posture

This package provides the independent review dossier and external client interoperability analysis required before mounting the remote MCP proposal intake surface (`lumiere_propose_expense_review`).

**Current Posture (Hard Invariants):**
- The MCP HTTP handlers (`handle`, `handle_delegated`, `handle_native_delegated`, `protected_resource_metadata`) are **strictly unmounted** and are not wired into any public Axum router in `api-server`.
- The public tool contract (`public-tool-v1.json`) is **write-only to a personal proposal inbox** and accepts only a bounded permutation of three reviewed layout sections (`monthly_expense_review_v1`) plus a lowercase UUIDv4 `requestId`.
- The MCP surface **never reads ERP records, never executes a report, never invokes an AI model/provider, and never returns ERP values, internal IDs, report bytes, or grant digests**.
- The only successful tool reply is the fixed static string: `"Request received. Open Reports in Lumière."`
- Every HTTP response sets `Cache-Control: no-store`.
- All authentication, authorization, introspection, and native grant failures are opaque to remote callers.

---

## 2. Trust Boundaries & Data-Flow Architecture

### 2.1 Trust Boundaries

| Boundary | Entities | Enforcement Mechanism |
| --- | --- | --- |
| **TB-1: External Client → MCP Resource Server** | External MCP host (Claude / ChatGPT / custom client) → Unmounted `api-server` MCP adapter (`mcp.rs`, `wire.rs`) | TLS-only HTTPS resource URL, strict `POST` on exact resource path (no query string), explicit HTTPS `Origin` allowlist when present, single `Authorization: Bearer <token>` (zero cookie/session fallback), `Content-Type: application/json`, `Accept` containing both `application/json` and `text/event-stream`, `MCP-Protocol-Version: 2025-11-25`, 20 KiB RPC byte cap, `RawValue` duplicate-key preservation. |
| **TB-2: MCP Resource Server → OAuth Authorization Server** | `OAuthTokenVerifier` (`mcp/oauth.rs`) → Trusted OAuth 2.0 AS (RFC 7662 introspection or pinned JWKS) | Dedicated HTTPS client (`no_proxy()`, `redirect::Policy::none()`, 10 s timeout, 64 KiB body cap, `application/json` content-type check) or asymmetric-only JWT verification (`RS*`/`ES*`/`EdDSA`; `HS*`/`none` and `jku`/`x5u`/`jwk` headers unconditionally rejected). Strict `active`, `iss`, `aud` (RFC 8707), `client_id`, `sub`, `exp`, `nbf`, `iat`, `scope` (`reports.expense.propose`), and server-side `SubjectMapper` binding to canonical 64-hex Lumière `actor_identity`. |
| **TB-3: MCP Resource Server → Native Authority Owner (SpacetimeDB)** | `NativeIntakeHost` (`IntakePrincipal` + `NativeGrantResolver` + `NativePendingOwner` in `lifecycle.rs`) → SpacetimeDB (`resolve_ai_symbolic_intake_grant` & `submit_ai_symbolic_proposal`) | Dedicated `symbolic_proposal_intake` service identity token (rejects empty tokens and any token shared with browser sessions, WorkOS/ERP tokens, API server admin token, `ai_spend_writer` token, or incoming OAuth bearer). `no_proxy()`, `redirect::Policy::none()`, 64 KiB bounded read, exact `grantDigest == grant.fingerprint()`, exact `placementGeneration`, live membership/role/policy/company re-verification on EVERY request (including `initialize`, `tools/list`, `tools/call`, and retries). |
| **TB-4: Personal Proposal Inbox → Human Execution in Lumière Reports** | Pending `ai_symbolic_proposal` row → Interactive actor in Lumière Reports UI | Completely separate interactive human session. External client has zero authority to accept, prepare, confirm, run, or download reports. Accepted layouts become actor-owned unbound `ManifestV2` drafts; every report run requires interactive human confirmation and fresh source authorization inside Lumière Reports. |

### 2.2 End-to-End Data-Flow Diagram

```mermaid
flowchart LR
    Client["External MCP Client\n(Claude / ChatGPT / OAuth 2.1)"]
    AS["OAuth 2.1 Authorization Server\n(RFC 8414 / RFC 7662 / JWKS)"]
    MCP["MCP Adapter (UNMOUNTED)\nHandleDelegated + Wire + Compiler"]
    Mapper["Server-Side SubjectMapper\n(iss, sub, client_id -> 64-hex actor)"]
    Host["NativeIntakeHost\n(Dedicated IntakePrincipal)"]
    STDB_R["SpacetimeDB Private Procedure\nresolve_ai_symbolic_intake_grant"]
    STDB_W["SpacetimeDB Private Reducer\nsubmit_ai_symbolic_proposal"]
    Inbox["Personal Proposal Inbox\n(Unbound DesignV1 Drafts)"]
    Reports["Lumiere Reports UI\n(Human Review + Confirm + Private PDF)"]

    Client -->|"1. GET /.well-known/oauth-protected-resource<path>"| MCP
    Client -->|"2. OAuth 2.1 + PKCE + RFC 8707 resource"| AS
    Client -->|"3. POST <resource> + Bearer + JSON-RPC"| MCP
    MCP -->|"4. RFC 7662 Introspect / Asymmetric JWT"| AS
    MCP -->|"5. Map external sub -> canonical actor"| Mapper
    MCP -->|"6. Live grant lookup (EVERY request)"| Host
    Host -->|"7. IntakePrincipal Bearer (no proxy/redirect)"| STDB_R
    STDB_R -->|"8. Live grant + endpoint + policy + grantDigest"| Host
    MCP -->|"9. Compile raw proposal bytes (16 KiB cap)"| MCP
    MCP -->|"10. Atomic commit (same IntakePrincipal)"| Host
    Host -->|"11. submit_ai_symbolic_proposal"| STDB_W
    STDB_W -->|"12. Idempotent pending row + audit"| Inbox
    MCP -->|"13. Fixed text reply + Cache-Control: no-store"| Client
    Inbox -.->|"14. Separate interactive human flow only"| Reports
```

---

## 3. Threat Model & Mitigations

| Threat ID | Threat Scenario | Impact | Implemented Controls |
| --- | --- | --- | --- |
| **T-01** | **Confused Deputy / Browser Session Fallback** — External client or attacker sends WorkOS cookies, ERP bearer tokens, API admin tokens, or `ai_spend_writer` tokens to MCP endpoint. | Unauthorized privilege escalation or cross-surface execution. | `mcp.rs` ignores `Cookie` headers completely. `OAuthTokenVerifier` accepts only verified OAuth credentials bound to `endpoint.issuer` and `endpoint.resource`. `IntakePrincipal::new` rejects empty tokens and any token matching API server admin, report writer, or browser/ERP tokens. `handle_native_delegated` rejects any incoming bearer matching the intake principal token. |
| **T-02** | **Token Replay Across Tenants, Companies, Clients, or Endpoints** — Valid OAuth token for Client A / Company 1 / Org 1 replayed against Client B / Company 2 / Org 2. | Cross-tenant or cross-company proposal injection. | `OAuthTokenVerifier` verifies exact `iss`, exact RFC 8707 `aud`, and maps `(iss, sub, client_id)` strictly on the server (never from request body). `ResolvedNativeGrant::verify_token_binding` enforces exact equality across `issuer`, `audience`, `client_id`, `actor_identity`, `subject`, `organization_id`, `company_id`, `endpoint_id`, `placement_generation`, and `grant_revision`. |
| **T-03** | **Stale Authority / Post-Revocation Replay** — User revokes consent, loses company/role access, changes privacy policy, or platform rotates endpoint revision/placement while OAuth access token is still unexpired. | Post-revocation writes or discovery after disconnect. | `handle_delegated` calls `resolve_ai_symbolic_intake_grant` on **every single request** (including `initialize`, `tools/list`, `tools/call`, and retries). `ResolvedNativeGrant` verifies `grant_digest == grant.fingerprint()`, `placement_generation`, `tenant_enabled`, `interactive_member`, `active_company_ids`, `active_role_ids`, `authorization_revision`, `policy_revision`, and `authorize_proposal`. SpacetimeDB `submit_ai_symbolic_proposal` re-runs `reauthorize()` atomically inside the write transaction. |
| **T-04** | **Prompt Injection / Data Exfiltration via Tool Output or Error Channels** — External agent attempts to extract expense totals, receipts, company names, internal IDs, or grant digests through payloads, malformed inputs, or conflict errors. | Unauthorized ERP data disclosure. | The MCP adapter has **no read path** to ERP tables or reports. Compiler compiles raw UTF-8 bytes into a closed 3-block permutation (`DesignV1`) discarding all untrusted strings. Success returns only `"Request received. Open Reports in Lumière."` Errors return only static HTTP statuses with empty bodies or standard static JSON-RPC messages (`Invalid params`, `Request ID conflict`, `Intake unavailable`). |
| **T-05** | **JSON Duplicate-Key Smuggling / Schema Normalization Bypass** — Attacker sends duplicate JSON keys (e.g. two `schemaVersion` or `requestId` keys) hoping parser normalization accepts an unintended value. | Integrity bypass or ambiguous proposal signing. | `wire.rs` borrows `proposal` as `&serde_json::value::RawValue` and passes original UTF-8 bytes directly to `compiler::compile`. `Object<T>` enforces named-key map deserialization with `#[serde(deny_unknown_fields)]` and serde's duplicate-field rejection at every object boundary. |
| **T-06** | **Idempotency Hijacking / Request-ID Collision** — Attacker reuses a `requestId` with a modified layout or across another client/actor. | Silent layout overwrite or cross-client collision. | `request_key` hashes `(organization_id, company_id, actor_identity, issuer, audience, subject, client_id, request_id)` with domain separator `lumiere:reports.expense_review.propose:v1\0`. `request_digest` binds `(request_key, design, grant_digest)`. Identical replays succeed idempotently; any changed layout or replaced grant returns conflict/denial. |
| **T-07** | **JWT Algorithm Confusion / Key Injection / Introspection SSRF** — Attacker crafts `HS256`/`none` JWT, embeds `jku`/`x5u`/`jwk`, or triggers HTTP redirect/oversized body from introspection endpoint. | Forged authentication or memory exhaustion. | `JwtConfig` allows only asymmetric algorithms (`RS*`, `PS*`, `ES*`, `EdDSA`), forbids `jku`/`x5u`/`jwk`, requires valid `kid` in pinned `JwkSet`, and restricts `typ` to `at+jwt`/`JWT`. `IntrospectionConfig` requires strict HTTPS URL (no userinfo/query/fragment), `no_proxy()`, `redirect::Policy::none()`, 10 s timeout, `application/json` content-type, and 64 KiB streaming byte bound. |
| **T-08** | **Cross-Origin / DNS Rebinding / CSRF Abuse** — Browser tab attempts cross-origin POST to MCP endpoint. | Unauthorized invocation from untrusted web origins. | `check_endpoint` rejects any request carrying an `Origin` header not explicitly present in the HTTPS `endpoint.origins` allowlist (returning `403 Forbidden`). No cookies are ever honored. |
| **T-09** | **Inbox Exhaustion / DoS** — Compromised external client floods the actor's proposal inbox. | Availability degradation for the human actor. | Bounded RPC payload (20 KiB), bounded proposal payload (16 KiB), bounded canonical design (1024 bytes), native SpacetimeDB cap of `MAX_PENDING = 20` active pending proposals per actor (shared across companies/clients; identical replays consume zero slots), and `MAX_INBOX = 50` projection bound. Host ingress rate limits are required before public mounting (§6). |

---

## 4. Exact Public Tool Schema (`lumiere_propose_expense_review`)

The tool definition is pinned statically in `api-server/src/reports/symbolic/mcp/public-tool-v1.json` (SHA-256: `4fc0b330dc8e641305e9c8998190d60098459e9465166ad291637f50a00e6609`) and MUST NOT change without a new tool version and fresh independent review:

- **Name:** `lumiere_propose_expense_review`
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`
- **Inputs (`additionalProperties: false`, required: `requestId`, `proposal`):**
  - `requestId`: lowercase UUIDv4 string matching `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
  - `proposal` (`additionalProperties: false`, required: `schemaVersion`, `design`, `blocks`):
    - `schemaVersion`: `const: 1`
    - `design`: `const: "monthly_expense_review_v1"`
    - `blocks`: array of exactly 3 unique objects drawn from the finite 3-element enum (`when` on `y3 > 0` for `missing_posting_count` / `no_missing_posting`; `fact` `expense_count_and_total(y1, y2)`; `fact` `missing_receipt_count(y4)`).
- **Cardinality:** There are exactly $3! = 6$ valid semantic layouts. No free-form text, dates, company IDs, filters, or SQL/expressions can be submitted.
- **Output:** Fixed text content item `{"content":[{"type":"text","text":"Request received. Open Reports in Lumière."}]}`.

---

## 5. OAuth 2.1, Discovery & Native Grant Binding Contract

### 5.1 Protected Resource Metadata (RFC 9728)
- **Endpoint:** `GET /.well-known/oauth-protected-resource{resource.path}` (e.g., `/.well-known/oauth-protected-resource/v1/mcp/symbolic-expense`).
- **Headers:** `Cache-Control: no-store`. Rejects non-`GET` (`405 Allow: GET`), query parameters (`404`), and disallowed `Origin` (`403`). Returns `404` when `endpoint.enabled == false`.
- **Body:**
  ```json
  {
    "resource": "https://mcp.lumiere.example/v1/mcp/symbolic-expense",
    "authorization_servers": ["https://auth.example.com"],
    "scopes_supported": ["reports.expense.propose"],
    "bearer_methods_supported": ["header"]
  }
  ```

### 5.2 WWW-Authenticate Challenges (RFC 6750 + RFC 9728)
- Missing / invalid / expired / inactive / unmapped bearer token → `401 Unauthorized`:
  `WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource<path>", scope="reports.expense.propose"`
- Valid authenticated token missing exact scope `reports.expense.propose` → `403 Forbidden`:
  `WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource<path>", scope="reports.expense.propose", error="insufficient_scope"`

### 5.3 Token Validation (RFC 7662, Pinned Asymmetric JWT & Live Cached HTTPS JWKS)
1. **Introspection (RFC 7662):** `POST <https-introspection-url>` with `application/x-www-form-urlencoded` (`token=<bearer>&token_type_hint=access_token`), authenticated via RFC 7662 resource-server credentials (`ClientSecretBasic` or dedicated introspection bearer), `no_proxy()`, `redirect::Policy::none()`, 10 s timeout, 64 KiB body limit, `application/json` content-type. Requires `active == true` and `token_type` (if present) equal to `Bearer` (case-insensitive).
2. **Asymmetric JWT — Pinned or Live Cached HTTPS JWKS (`mcp/jwks.rs` + `mcp/oauth.rs`):**
   - Supports both static host-pinned `JwkSet` (`OAuthBackend::Jwt`) and live rotating HTTPS JWKS (`OAuthBackend::LiveJwks` backed by `CachedJwksClient`).
   - Explicit asymmetric signing algorithm allowlist only (`RS256/384/512`, `PS256/384/512`, `ES256/384`, `EdDSA`); unconditionally rejects `HS*`, `none`, `jku`, `x5u`, `jwk`, missing/invalid `kid`, non-access-token `typ`, non-signature `use`, and key-algorithm mismatches.
   - **`CachedJwksClient` (`mcp/jwks.rs`)**:
     - Enforces strict HTTPS URL (no userinfo, query, or fragment), `no_proxy()`, `redirect::Policy::none()`, 10 s timeout, strict `application/json` content-type, bounded streaming read (`<= 64 KiB`), and `<= 128` keys.
     - Filters fetched keysets to asymmetric public signing keys (`RSA`, `EC`, `OKP`) and unconditionally rejects symmetric `oct` keys (and ambiguous duplicate `kid` entries) even if returned by the IdP.
     - Enforces bounded cache TTL (`1 s..=3600 s`) and bounded minimum refresh interval (`1 s..=300 s`) with single-flight refresh coalescing so `kid`-miss traffic cannot trigger refresh storms against the IdP. On expiry or `kid` miss (when cooldown permits), refreshes once and fails closed (`None`) without leaking upstream HTTP errors or key material.
3. **Server-Side Subject Directory (`SubjectDirectory` in `mcp/oauth.rs`):**
   - Production JSON-backed `SubjectMapper` loaded via `SubjectDirectory::from_json_bytes(&[u8])` (`schemaVersion: 1`, `#[serde(deny_unknown_fields, rename_all = "camelCase")]`, bounded `<= 256 KiB`):
     ```json
     {
       "schemaVersion": 1,
       "entries": [
         {
           "issuer": "https://auth.example.com",
           "externalSubject": "idp-user-01J9XYZ",
           "clientId": "claude-expense-client",
           "organizationId": 1,
           "companyId": 1,
           "endpointId": "mcp-expense-pilot",
           "actorIdentity": "<64-lowercase-hex-spacetimedb-identity>",
           "expectedGrantRevision": 1
         }
       ]
     }
     ```
   - Fails closed at load time on unknown fields, oversized payloads, non-HTTPS `issuer`, wildcard or malformed `externalSubject`/`clientId`, non-canonical `actorIdentity`, zero `organizationId`/`companyId`/`expectedGrantRevision`, or duplicate `(issuer, externalSubject, clientId)` keys. Redacts `Debug` output to entry count only.
4. **Deployment Cohesion Validator (`OAuthHostConfig` in `mcp/oauth.rs`):**
   - Validates cohesion across `Endpoint`, `OAuthBackend`, `SubjectDirectory`, and `IntakePrincipal` before constructing runtime verifiers/hosts: enforces strict HTTPS `resource` and `issuer`, strict duplicate-free HTTPS `origins`, asymmetric-only JWT algorithms, non-empty `SubjectDirectory`, exact `issuer` alignment for every mapped subject, and exact `organization_id` alignment against `IntakePrincipal`.
   - Always constructs with `enabled == false` (default-off posture) and redacts credentials/subjects in `Debug` output.
5. **Claim Checks (all backends):**
   - `iss == endpoint.issuer` (exact string equality; HTTPS URL)
   - `aud` (string or array `<= 32` valid identifiers) contains exact `endpoint.resource` (RFC 8707 resource indicator)
   - `client_id` (or `azp` if JWT; if both present, must be identical) is non-empty valid identifier
   - `sub` is non-empty valid identifier, explicitly mapped server-side via `SubjectMapper` (`SubjectDirectory` / `StaticSubjectMapper`) on `(iss, sub, client_id)` to canonical 64-hex `actor_identity` + `(organization_id, company_id, endpoint_id)` (never read from request body)
   - `exp > now_unix` (checked against verifier clock AND live SpacetimeDB `nowUnix`)
   - `nbf` (if present): `0 < nbf <= now_unix + clock_skew` and `nbf < exp` (default `clock_skew = 0`, max configurable `30 s`)
   - `iat` (if present): `0 < iat <= now_unix + clock_skew` and `iat < exp`
   - `scope` (or `scp` array for JWT) contains exact token `reports.expense.propose`

### 5.4 Live Native Grant Binding (`resolve_ai_symbolic_intake_grant` + `submit_ai_symbolic_proposal`)
- Invoked on **every** authenticated MCP request (including `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, and retries) using `IntakePrincipal` (the dedicated registered active `symbolic_proposal_intake` service identity).
- Calls `POST /v1/database/{module}/call/resolve_ai_symbolic_intake_grant` with `[organization_id, company_id, endpoint_id, actor_identity_hex]`, `no_proxy()`, `redirect::Policy::none()`, 15 s timeout, 64 KiB cap.
- Verifies:
  - Non-null response and valid wire schema (`deny_unknown_fields`).
  - `grant.fingerprint() == grantDigest`.
  - `endpoint.placementGeneration == grant.scope.placementGeneration == expected_placement_generation`.
  - Exact match of `issuer`, `audience`, `client_id`, `actor_identity`, `subject`, `organization_id`, `company_id`, `endpoint_id`, and pinned `grant_revision` between `VerifiedToken` and live native grant.
  - `authorize_proposal(&grant, &context)` succeeds against live `tenantEnabled`, `interactiveMember`, `activeCompanyIds`, `activeRoleIds`, `authorizationRevision`, `policyRevision`, `endpoint.validUntilUnix`, `endpoint.zeroRetention`, `grant.expiresAtUnix`, and `!grant.revoked`.
- Commits `submit_ai_symbolic_proposal` via `ProposalService<NativePendingOwner>` using the **same** `IntakePrincipal`.

---

## 6. Operational Bounds, Forbidden Capabilities & Kill-Switch / Rollback

### 6.1 Size, Rate & Idempotency Bounds

| Parameter | Bound | Enforcement Layer |
| --- | --- | --- |
| HTTP JSON-RPC request body | `<= 20 KiB` (`20,480` bytes) | `mcp.rs` (`MAX_RPC_BYTES`, returns `413`) |
| Raw proposal JSON bytes | `<= 16 KiB` (`16,384` bytes) | `compiler.rs` (`MAX_PROPOSAL_BYTES`) |
| Canonical `design_json` | `<= 1,024` bytes | SpacetimeDB `symbolic_proposals.rs` |
| Bearer token length | `<= 16 KiB` (`16,384` bytes) | `mcp/oauth.rs` (`MAX_BEARER_BYTES`) |
| JSON-RPC string `id` length | `<= 128` bytes | `mcp/wire.rs` |
| Introspection / live JWKS response body | `<= 64 KiB`, `10 s` timeout (JWKS TTL `1 s..=3600 s`, refresh cooldown `1 s..=300 s`) | `mcp/oauth.rs`, `mcp/jwks.rs` |
| Server-side `SubjectDirectory` JSON | `<= 256 KiB`, `schemaVersion: 1`, `deny_unknown_fields`, unique `(iss, sub, client_id)` | `mcp/oauth.rs` |
| Native grant resolution body | `<= 64 KiB`, `15 s` timeout | `lifecycle.rs` |
| Native proposal commit timeout | `20 s` timeout | `lifecycle.rs` |
| Pending proposals per actor | `<= 20` active pending (across companies/clients) | SpacetimeDB `submit_ai_symbolic_proposal` |
| Idempotency key scope | `(org, company, actor, iss, aud, sub, client_id, request_id)` | `lifecycle.rs` + SpacetimeDB `ai_symbolic_proposal.request_key` |
| Ingress rate limit (pre-mount requirement) | Required at reverse proxy / WAF before mounting: recommended `<= 30 req/min` per `(client_id, actor)` and `<= 60 req/min` per IP for metadata/RPC | **Not yet configured (unmounted)** |

### 6.2 Forbidden Capabilities Checklist (MUST Remain Permanently Denied on This Surface)
- [ ] **No ERP read tools** (`resources/list`, `resources/read`, `prompts/list`, `tools/call` for any report/query/table).
- [ ] **No report execution or confirmation tools** (external clients cannot prepare, confirm, run, or download PDFs).
- [ ] **No generic reducer or agent-catalog dispatch** (`submit_ai_symbolic_proposal` has `Exposure::Denied` in `generated_reducer_contract.rs`).
- [ ] **No server-initiated sampling, elicitation, or roots** (`capabilities` advertises only `{"tools":{"listChanged":false}}`).
- [ ] **No browser cookie / WorkOS session / ERP bearer / `ai_spend_writer` fallback**.
- [ ] **No dynamic tool lists** (`tools/list` is byte-for-byte static `public-tool-v1.json`).
- [ ] **No unencrypted HTTP public transport or wildcard `Origin` / `audience` / `scope`**.
- [ ] **No external disclosure of derived summaries, counts, totals, or raw records** (`authorize_recipient` denies `Summary`, `SelectedRecords`, `ProtectedDocument`).

### 6.3 Kill-Switch & Rollback Procedure

Four independent kill-switches exist, ordered from broadest to narrowest blast radius:

1. **Global Endpoint Disable (Immediate, Zero DB Writes):** Set `endpoint.enabled = false` in deployment config (or unroute the MCP path at ingress). Both `POST <resource>` and `GET /.well-known/oauth-protected-resource<path>` immediately return `404 Not Found` with `Cache-Control: no-store`.
2. **Service Principal Deactivation (SpacetimeDB):** Revoke/deactivate the `symbolic_proposal_intake` entry in `cold_tier_service_identity`. Both `resolve_ai_symbolic_intake_grant` and `submit_ai_symbolic_proposal` immediately deny all requests.
3. **Tenant-Level Endpoint Disable (SpacetimeDB):** Organization admin calls `set_ai_symbolic_endpoint_enabled(enabled: false)` (or platform updates/expires `configure_ai_symbolic_endpoint`). All external calls for that tenant/company fail closed immediately on the next request.
4. **Per-Actor Consent Revocation (SpacetimeDB):** Actor calls `set_ai_symbolic_grant(revoke: true)`. Immediately invalidates outstanding pending proposals and blocks all subsequent discovery, calls, and retries for that actor.

**Rollback Safety:** Disabling external intake does **not** affect standard Lumière Reports summaries, existing accepted personal layouts, or authorized historical PDF downloads. No database schema downgrade is required to disable MCP intake.

---

## 7. External Client Interoperability Analysis

### 7.1 Protocol & Transport Matrix

| Requirement | Lumière MCP Adapter (`mcp.rs` + `wire.rs` + `oauth.rs`) | Claude (Anthropic Remote MCP / Connectors) | ChatGPT (OpenAI MCP / Apps SDK) | WebMCP (Chromium `navigator.modelContext` / `document.modelContext`) |
| --- | --- | --- | --- | --- |
| **Transport** | Streamable HTTP (`POST` only; `GET` returns `405`, stateless JSON responses) | Streamable HTTP (preferred) or legacy SSE; supports stateless JSON replies to `POST` without requiring an open `GET` SSE stream | Streamable HTTP (standard MCP Apps / Connectors); expects `POST` JSON-RPC responses (JSON or SSE) | In-browser JS API (`document.modelContext` / `navigator.modelContext`); no HTTP/SSE transport |
| **MCP Protocol Version** | Pinned strictly to `2025-11-25`. `initialize` negotiates down to `2025-11-25`; subsequent requests require header `MCP-Protocol-Version: 2025-11-25`. | Negotiates `2025-03-26`, `2025-06-18`, or `2025-11-25` via `initialize` and sends `MCP-Protocol-Version` on subsequent calls. **Gap to verify:** confirm current production Claude connector sends `2025-11-25` when server responds `2025-11-25` (some clients pin `2025-06-18` and abort if server only speaks `2025-11-25`). | Negotiates MCP revision via `initialize` and sends `MCP-Protocol-Version`. **Gap to verify:** confirm ChatGPT's active connector supports `2025-11-25` negotiation and strict `MCP-Protocol-Version: 2025-11-25` header enforcement. | Not JSON-RPC; browser-native `registerTool` / `getTools` / `executeTool`. Chromium 154 exposed `document.modelContext` with JSON-string `inputSchema`; newer W3C/Blink drafts move to `navigator.modelContext` with object schemas. |
| **`Accept` Header** | Requires BOTH `application/json` and `text/event-stream` with `q > 0` (`406` otherwise). | Standard MCP Streamable HTTP clients send `Accept: application/json, text/event-stream`. | Standard MCP Streamable HTTP clients send `Accept: application/json, text/event-stream`. **Gap to verify:** some HTTP probes or health checks send `Accept: application/json` only (would receive `406`). | N/A (in-process browser API). |
| **OAuth 2.1 + PKCE + Discovery** | Implements RFC 9728 (`/.well-known/oauth-protected-resource<path>`) + `WWW-Authenticate` `resource_metadata` + RFC 8707 `aud` + RFC 7662 introspection / asymmetric JWT. | Requires RFC 9728 Protected Resource Metadata → Authorization Server's RFC 8414 Metadata (`/.well-known/oauth-authorization-server`) + OAuth 2.1 Authorization Code + PKCE (`S256`) + RFC 8707 `resource` parameter. | Requires RFC 9728 Protected Resource Metadata → RFC 8414 AS Metadata + OAuth 2.1 + PKCE (`S256`) + RFC 8707 `resource` parameter. | Browser origin session/permission boundary (`Permissions-Policy: tools=(self)`). No OAuth 2.1 / client identity attestation from the calling agent! |
| **Client Registration (DCR / CIMD / Pre-Registered)** | Native `ai_symbolic_endpoint` requires a platform-verified exact `client_id` per registered endpoint (`configure_ai_symbolic_endpoint`). | Claude Remote MCP Connectors support OAuth Dynamic Client Registration (RFC 7591 DCR) and Client ID Metadata Documents (CIMD) or pre-registered OAuth clients in enterprise/custom connectors. **Critical interoperability note:** Lumière's native model intentionally rejects arbitrary dynamic `client_id`s; the OAuth AS must map approved Claude connector registrations to a platform-verified `client_id` (or issue static pre-registered client credentials). | ChatGPT MCP Connectors support RFC 7591 DCR (and enterprise pre-registered OAuth clients). Same constraint as Claude: arbitrary unverified DCR `client_id`s are rejected unless mapped/pinned to a platform-verified `client_id` in `ai_symbolic_endpoint`. | No cryptographic client identity: the page **cannot identify the calling browser agent** (`index.html` explicitly warns of this). |
| **CORS / `Origin` Header** | Rejects any `Origin` header not in explicit HTTPS `endpoint.origins` allowlist (`403`). Server-to-server calls omitting `Origin` are allowed. No `Access-Control-Allow-*` CORS preflight handler is implemented (`OPTIONS` returns `405`). | Server-to-server connector traffic normally omits `Origin`; browser-based MCP inspector/dev tools send `Origin` and `OPTIONS` preflight (would require explicit allowlisted CORS handling only if browser-hosted MCP clients are ever permitted). | Server-to-server ChatGPT MCP connector traffic normally omits `Origin`. | Same-origin document + strict CSP (`connect-src 'none'`, `frame-ancestors 'none'`). |
| **Method Surface** | `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` only. `GET` returns `405`; `DELETE` returns `405`; `resources/*` & `prompts/*` return `-32601`. | Compatible with stateless Streamable HTTP servers that return `405` on `GET` (per MCP 2025-11-25 spec §Streamable HTTP: servers not offering SSE streams return `405 Method Not Allowed` to `GET`). | Compatible with stateless Streamable HTTP servers returning `405` on `GET`, provided `tools/list` and `tools/call` succeed cleanly. **Gap to verify:** whether ChatGPT sends `notifications/roots/list_changed` or `logging/setLevel` and tolerates `400`/`-32601`. | Local demo registers only `lumiere_propose_expense_review` with explicit trusted user-activation modal confirmation. |

### 7.2 Specific Interoperability Notes by Client

#### Claude (Anthropic Remote MCP / Connectors)
- **Expected Handshake:**
  1. `POST <resource>` without bearer → receives `401` + `WWW-Authenticate: Bearer resource_metadata="...", scope="reports.expense.propose"`.
  2. `GET /.well-known/oauth-protected-resource<path>` → discovers `authorization_servers: [issuer]` and `scopes_supported: ["reports.expense.propose"]`.
  3. Fetches `<issuer>/.well-known/oauth-authorization-server` (RFC 8414 — hosted by the configured OAuth AS, **not** `api-server`), runs OAuth 2.1 + PKCE (`S256`) with `resource=<endpoint.resource>` and `scope=reports.expense.propose`.
  4. Sends `POST <resource>` with `Authorization: Bearer <token>`, `Accept: application/json, text/event-stream`, `Content-Type: application/json`, `initialize` → negotiates `protocolVersion: "2025-11-25"`.
  5. Sends `notifications/initialized` with `MCP-Protocol-Version: 2025-11-25` → receives `202 Accepted`.
  6. Calls `tools/list` → discovers `lumiere_propose_expense_review` with `readOnlyHint: false`, `idempotentHint: true`.
  7. Calls `tools/call` with UUIDv4 `requestId` and 3-block `proposal` → receives `"Request received. Open Reports in Lumière."`
- **Loopback Wire Conformance Status:** Full synthetic loopback handshake (RFC 9728 `401` challenge + metadata → live JWKS RS256 JWT → `initialize` → `notifications/initialized` → `ping` → `tools/list` parity with `public-tool-v1.json` → `tools/call` + identical replay + conflicting replay → post-revocation `403`) is verified in `api-server/src/reports/symbolic/mcp/interop_tests.rs`. Live production Claude connector registration and execution remain **unverified / pending**.
- **Known Integration Requirements Before Live Testing:**
  - Confirm external OAuth AS supports RFC 8414 metadata, RFC 8707 `resource` audience binding, PKCE `S256`, and either RFC 7662 introspection or RS256/ES256/EdDSA access tokens.
  - Confirm whether Claude's production connector currently negotiates `2025-11-25` cleanly or requires backwards-negotiated `2025-06-18` support (currently intentionally pinned strictly to `2025-11-25`).
  - Confirm `client_id` registration model (pre-registered connector vs CIMD/DCR mapped to a verified `ai_symbolic_endpoint.client_id`).

#### ChatGPT (OpenAI MCP / Apps SDK)
- **Expected Handshake:** Follows the same RFC 9728 → RFC 8414 → OAuth 2.1 + PKCE + RFC 8707 → Streamable HTTP `initialize` → `notifications/initialized` → `tools/list` → `tools/call` sequence.
- **Loopback Wire Conformance Status:** Full synthetic loopback handshake (`GET`/`DELETE` `405 Allow: POST`, `Accept` negotiation, `initialize` version negotiation to `2025-11-25`, `notifications/initialized`, `resources/list` & `prompts/list` `404`/`-32601`, `403 error="insufficient_scope"` challenge, and zero-leak `tools/call` via RFC 7662 introspection) is verified in `api-server/src/reports/symbolic/mcp/interop_tests.rs`. Live production ChatGPT connector registration and execution remain **unverified / pending**.
- **Known Integration Requirements Before Live Testing:**
  - Verify ChatGPT's connector handles `405 Method Not Allowed` on `GET` gracefully (stateless Streamable HTTP).
  - Verify ChatGPT respects `annotations.readOnlyHint: false` (triggers user confirmation UI before invoking write tool) and does not require `outputSchema` or Apps SDK `_meta["openai/outputTemplate"]` extensions for plain text tool responses.
  - Verify ChatGPT sends `MCP-Protocol-Version: 2025-11-25` after `initialize` returns `protocolVersion: "2025-11-25"`.
  - Verify ChatGPT does not fail when `tools/call` receives `403` `error="insufficient_scope"` during scope step-up tests.

#### WebMCP (Chromium `document.modelContext` / `navigator.modelContext`)
- **Current Isolated Implementation:** `sandbox-controller/test/webmcp/{index.html, demo.mjs, browser.test.mjs}`.
- **Security Posture:**
  - Strictly a **local, zero-network, synthetic demo** (`https://webmcp-test.invalid/`, CSP `connect-src 'none'`, zero cookies, zero storage, zero ERP requests).
  - Requires secure context, top-level browsing context (`top === window`), explicit trusted user activation (`event.isTrusted && navigator.userActivation.isActive`) to register and to confirm each invocation, `Permissions-Policy: tools=(self)`, and automatic unregistration on `pagehide` / `hashchange` / `popstate`.
  - **Architectural Limitation:** WebMCP does **not** provide cryptographic attestation of the calling agent's `client_id` or OAuth delegation. Therefore, WebMCP MUST NOT be wired directly to `submit_ai_symbolic_proposal` or any authenticated Lumière proposal inbox without an independent browser-agent identity and consent architecture review.

---

## 8. Verification Status: Verified vs. Intentionally Unverified

### 8.1 Verified in Local / Loopback / Isolated Automated Tests
The following controls are verified by automated tests in this repository (using local loopback HTTP servers, synthetic RSA keys, synthetic SpacetimeDB stubs, and isolated Playwright/Chromium runs):
- **Static tool contract:** `public-tool-v1.json` schema parity with `monthly-expense-review-v1.json` and zero ERP/instance data leakage (`api-server/src/reports/symbolic/mcp/tests.rs`).
- **Compiler & wire strictness:** Duplicate JSON key rejection via `RawValue`, 16 KiB proposal cap, 20 KiB RPC cap, exact 3-block permutation, strict lowercase UUIDv4 `requestId`, rejection of unknown fields, `resources/*`, malformed envelopes, and bad HTTP methods/headers (`compiler.rs`, `mcp/tests.rs`).
- **OAuth 2.1 validation, live HTTPS JWKS & deployment cohesion (`mcp/oauth.rs`, `mcp/jwks.rs`):**
  - Loopback HTTP RFC 7662 introspection (active/inactive, issuer mismatch, audience mismatch, expired `exp`, future `nbf`, future/invalid `iat`, missing scope → `403 insufficient_scope`, unmapped `sub`, non-Bearer `token_type`, HTTP redirect denial, oversized response denial, non-JSON content-type denial).
  - Asymmetric RS256 JWT verification with real RSA keypairs (`jsonwebtoken` + `rsa`), rejecting `HS256` symmetric algorithms, unknown `kid`, tampered signature, `jku`/`jwk` header injection, and non-access-token `typ`.
  - Live loopback HTTPS/loopback JWKS caching (`CachedJwksClient` + `OAuthBackend::LiveJwks` in `mcp/interop_tests.rs`): key rotation from `key-v1` → `key-v2`, retired `key-v1` rejection, unknown-`kid` anti-storm refresh rate limiting (`min_refresh_interval`), cache TTL expiry forced refresh, symmetric `oct` JWK injection rejection, and transport hardening (HTTPS-only production URL, bounded TTL/cooldown, redirect/non-JSON/oversized rejection).
  - Server-side `SubjectDirectory::from_json_bytes` & `OAuthHostConfig` fail-closed validation (`mcp/interop_tests.rs`): rejects duplicate `(issuer, externalSubject, clientId)` keys, non-HTTPS issuers, non-canonical actor identities, zero org/company/grant-revision IDs, wildcard identifiers, unknown fields, oversized JSON (`> 256 KiB`), empty directories, issuer/organization mismatches against `Endpoint` and `IntakePrincipal`, and enforces default `enabled == false` with redacted `Debug` output.
- **External client loopback wire-protocol conformance (`mcp/interop_tests.rs`):**
  - **Claude Remote MCP conformance (synthetic loopback):** Unauthenticated `401` with exact RFC 9728 `WWW-Authenticate` (`Cache-Control: no-store`), `GET /.well-known/oauth-protected-resource<path>` exact JSON, authenticated `initialize` (`2025-11-25`), `notifications/initialized` (`202` empty body), `ping`, `tools/list` byte-exact match against `public-tool-v1.json`, `tools/call` fixed acknowledgement + identical replay + conflicting replay (`-32602 Request ID conflict`), and immediate post-revocation `403` on both `tools/list` and `tools/call`.
  - **ChatGPT MCP connector conformance (synthetic loopback):** `GET` & `DELETE` returning `405 Allow: POST`, `Accept` header enforcement, `initialize` version negotiation down/up to `2025-11-25`, `resources/list` & `prompts/list` returning `404` / `-32601`, insufficient-scope token returning `403` with `error="insufficient_scope"`, and `tools/call` verifying zero ERP data, internal IDs, secrets, or grant digests in any response.
- **Dedicated intake identity & live native grant binding (`lifecycle.rs`, `mcp/tests.rs`):**
  - `IntakePrincipal` rejects empty/malformed tokens and rejects reuse of browser, ERP, API admin, and `ai_spend_writer` tokens.
  - `handle_native_delegated` rejects any incoming OAuth bearer equal to the dedicated intake token.
  - Loopback HTTP tests exercise real `POST /v1/database/{module}/call/resolve_ai_symbolic_intake_grant` (both plain JSON string and SATS-JSON `{"ok": ...}` / `{"err": ...}` envelopes) and real `POST /v1/database/{module}/call/submit_ai_symbolic_proposal` under the same `IntakePrincipal`.
  - Live per-request re-check catches revoked grant, stale grant/endpoint revision, placement generation mismatch, tampered `grantDigest`, cross-client / cross-tenant / cross-company replay, role/company/policy drift, and `tenantEnabled: false` on both `tools/list` and `tools/call` retries.
  - Identical proposal replay returns exact `"Request received. Open Reports in Lumière."`; conflicting proposal replay returns opaque JSON-RPC `-32602` `"Request ID conflict"`; zero ERP data, internal IDs, report bytes, or grant digests appear in any response; `Cache-Control: no-store` is set on every response.
- **WebMCP isolated browser test (`sandbox-controller/test/webmcp/browser.test.mjs`):** Verifies default-off feature detection, `Permissions-Policy` denial, trusted user activation, invalid-input rejection without echoing private markers, cancellation, `AbortSignal`, scope cleanup on navigation, and zero network/cookie/storage egress (when run with Chromium supporting `--enable-blink-features=WebMCP`).

### 8.2 Intentionally Unverified (Blocked Until Public Exposure Gate Passes)
The following items remain **unverified** because public MCP routing, external OAuth AS registration, and live external client connections are intentionally disabled on this branch:
- **Live Claude (Anthropic Remote MCP / Connectors) end-to-end handshake** over public HTTPS against a production OAuth 2.1 AS (including protocol version negotiation `2025-11-25` vs `2025-06-18` and DCR/CIMD/pre-registered `client_id` flow).
- **Live ChatGPT (OpenAI MCP / Apps SDK) end-to-end handshake** over public HTTPS against a production OAuth 2.1 AS (including tool confirmation UX, `405` on `GET`, and `403 insufficient_scope` recovery).
- **Production OAuth Authorization Server configuration** (RFC 8414 metadata, PKCE enforcement, RFC 8707 `resource` binding, refresh token rotation, and production `SubjectMapper` backed by durable identity directory).
- **Production ingress & WAF controls** (TLS termination, per-client/per-actor/per-IP rate limiting, DDoS protection, structured audit log redaction verification).
- **Real WebMCP integration with an authenticated browser agent** (deliberately out of scope due to lack of cryptographic agent identity attestation in WebMCP).

---

## 9. Independent Sign-Off Checklist (Required Before Mounting Any Public Route)

No PR may mount `handle_delegated`, `handle_native_delegated`, or `protected_resource_metadata` onto a public Axum router until **all** sign-offs below are recorded.

### Security Reviewer Sign-Off
- [ ] Confirmed `public-tool-v1.json` matches pinned SHA-256 and exposes zero read/query/run capabilities.
- [ ] Confirmed `OAuthTokenVerifier` enforces HTTPS, `no_proxy()`, `redirect::Policy::none()`, strict `iss`/`aud`/`client_id`/`exp`/`nbf`/`iat`/`scope`, asymmetric-only JWT (if JWT mode used), and server-side `SubjectMapper`.
- [ ] Confirmed `IntakePrincipal` uses an isolated, separately provisioned `symbolic_proposal_intake` token distinct from API admin, `ai_spend_writer`, WorkOS, and browser/ERP credentials.
- [ ] Confirmed live `resolve_ai_symbolic_intake_grant` runs on every request and `submit_ai_symbolic_proposal` re-authorizes atomically inside SpacetimeDB.
- [ ] Confirmed ingress WAF/rate-limits and TLS 1.2+/1.3 termination are configured and tested in staging.
- [ ] Reviewed and approved kill-switch runbook (§6.3).

### Privacy Reviewer Sign-Off
- [ ] Confirmed zero ERP business data, internal identifiers, report bytes, or grant digests can be returned in MCP success or error responses.
- [ ] Confirmed `Cache-Control: no-store` on metadata and RPC responses and redaction of request/proposal/token payloads in access logs and general audit logs.
- [ ] Confirmed tenant opt-in (`tenantEnabled`), `ProviderMode` (`PrivateOnly` denial, `ApprovedZeroRetention` enforcement), and per-actor consent revocation work end-to-end.
- [ ] Confirmed external client has zero access to report execution, previews, or downloads (all `RecipientRequest` disclosure classes remain denied).

### Platform Reviewer Sign-Off
- [ ] Confirmed SpacetimeDB `resolve_ai_symbolic_intake_grant` and `submit_ai_symbolic_proposal` are deployed with reconciled contract pins and migration checksums.
- [ ] Confirmed `placement_generation` matches live tenant placement and stale placements fail closed.
- [ ] Confirmed staging end-to-end tests pass with real OAuth 2.1 AS and target external clients (Claude and/or ChatGPT) using synthetic tenant data before enabling any production tenant.
- [ ] Confirmed operational alerting on `503 Service Unavailable`, introspection failures, and intake conflict spikes.
