# Phase 1 manual formalities register

Choose an active company and open `/formalities` from Accounting or Documents. Both links use the existing product route policy. Formalities has no independent navigation entry. Register a one-off permit, registration, insurance renewal or other duty. Choose a preparer and a separate reviewer in the people directory. The creator cannot review. The register shows local cutoffs, assigned work, the next seven days, overdue duties, missing proof, blocked work and closed outcomes.

## Acceptance checks

| Scenario | Expected result | Where to test |
| --- | --- | --- |
| Review and reload | Attach the preparer's current managed document version and request review. Only the assigned reviewer can verify. Both participants reload the same verified revision and four history entries. An authorized retry returns its original outcome. The server rechecks current access before replay. A stale revision or a changed request with the same key returns a conflict. | [Policy](../../crates/policy-core/src/formalities.rs), [live scenario](../../scripts/test-formalities-register.py), [API readers](../../api-server/src/formalities.rs) |
| Accounting | Preview standalone deadlines and explicitly confirm an import. The existing ID and cutoff stay unchanged. A retry adds no mapping. An independent request against an already linked source conflicts. Legacy edits, completion, waiver and deletion remain blocked while linked. Cancellation restores the previous status and completion metadata, removes the active link and retains its history. | [Projection](../../spacetimedb/src/formalities/accounting.rs), Accounting suite and live scenario |
| Isolation and recovery | An unrelated member sees zero rows and zero actionable duties even with an exact title search. Changed or locked proof cannot authorize a review copy. Foreign scope and direct private-table reads fail. The organization journal reproduces the occurrence, receipt history and deadline link. | Live scenario and [generated reconstruction test](../../spacetimedb/tests/accounting/formality_recovery_test.rs) |

## Authority and storage

- Grant `formal_occurrence:read` and the relevant action. Creation needs `create`, preparation and review need `write`, and reassignment, waiver, cancellation and correction need `admin`. Participants must be active in the company. Field restrictions still apply. The UI also needs access to the authorized people directory.
- Proof requires Documents read access and an eligible current version owned by the preparer. A reviewer gets a scoped copy only during review or after verification. The download checks current placement, reads and verifies the stored bytes, then checks the session and revision again. A lock, changed version or revoked access can make a duty unavailable until access is restored.
- Linked duties also require Accounting read and write authority to update the deadline. Reopening historical outcomes, waiving and reversing a link require tax administration. A prior completion never supplies proof. The online preview flags duplicate and missing periods. Use the offline preview to identify rows without a known company before importing. It accepts a single authorized organization export and has no apply mode.
- The named operation `erp.change_formality` uses the session organization and actor. Supply both account preconditions, a request ID, the expected revision and an unchanged payload on retry. One transaction writes the private records, redacted audit, business change, organization journal and optional Accounting projection. Receipts retain the decision, actor and exact evidence pin. Correction appends a revision and requires new proof.
- List, detail, history, count and search use one participant filter. A long poll wakes after a local operation and rechecks authorization at least every 15 seconds while connected. Shared WebSocket subscriptions and generic SQL reads cannot subscribe to the register. A different API replica may take one polling interval to reflect a change.

## Reproduce locally

Use a disposable SpacetimeDB instance bound to loopback on port 39171 and a fresh database name. The test module enables development fixtures. Keep it off production servers. Generate the local SDK and contracts as in the repository build before compiling the API tests.

```sh
LUMIERE_ENABLE_DEV_REDUCERS=1 cargo build --manifest-path spacetimedb/Cargo.toml --locked --target wasm32-unknown-unknown --profile ci-contracts
wasm=spacetimedb/target/wasm32-unknown-unknown/ci-contracts/lumiere_v1.wasm
spacetime publish formalities-p1-accept --server http://127.0.0.1:39171 --bin-path "$wasm" --no-config
scripts/test-formalities-baseline.sh formalities-p1-accept 39171
cargo test --locked -p lumiere-policy-core
cargo test --locked -p api-server --lib formalities
python3 -B scripts/formalities_migration_preview.py scripts/tests/fixtures/formalities/baseline.json --organization 41
```

For the cross-user test, set `API_TEST` to the `api_server-…` test executable printed by Cargo. The runner creates a source database and a separate recovery database, then passes locally issued credentials to the [HTTP tests](../../api-server/src/http_app/formalities_test.rs) on standard input. It reads the generated table order from `.contracts-staging/manifests/reconstruction-manifest.json`. Stop the disposable server after the run.

```sh
python3 -B scripts/test-formalities-register.py "$wasm" --port 39171 --api-test "$API_TEST"
```

## Verification on the PR branch

| Check | Result |
| --- | --- |
| Development module | SpacetimeDB 2.8.2 passed all nine Accounting, Documents and Workflow regression suites. The runner also passed 46 web tests and eight baseline and preview tests. |
| Live acceptance | The production Axum router with local bearer tokens and a managed test blob passed normal review, locked evidence, removed reviewer and post-reversal preview. The same run checked a real sibling company, duplicate import and review, HTTP 409 for a stale review, legacy guards and a separate permit waiver. |
| Recovery | The runner applied the verified checkpoint for the four affected tables in generated order to a second database. It retried each populated batch and compared the IDs, snapshot, complete receipt history, cutoff and active mapping. The destination remains fenced because this exercise restores only the register and deadline. A full tenant restore remains a separate operational drill. |
| PostgreSQL | Version 68 adds the three projections and the receipt partitions. All 47 migration checks passed on PostgreSQL 18, including upgrade from a previous catalog and rollback compatibility. |
| Application tests | All 36 policy tests and 144 selected API tests passed, including commands, queries, realtime and document publications. The 11 product route tests and focused TypeScript check passed. TypeScript used locally generated candidate contracts. |
| Browser | A headless Chromium run with simulated sessions and HTTP responses exercised the actual register page, directory selection, conflict, retry, attachment, review and reload. The authenticated API run above tested the server separately. |
| Generated contracts | All 150 generator tests passed, including the separate staged migration check. All 539 tables passed tenant ownership and storage classification. The static C9 matrix, C2 commit coverage, release manifest, browser operation transport and operation census passed. The branch release workflow owns publication and pinning. |

The optimized development module used for the final database scenarios had SHA-256 `f8b7e891842663016ab0c28b60f074f699a2de406bd672239d3d26ae6ea319a7`. No production tenant data was used.
