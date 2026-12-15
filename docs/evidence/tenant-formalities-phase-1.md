# Manual formalities register, first implementation

The [Phase 1 plan](../plans/tenant-formalities-and-contract-lifecycle.md#phase-1) has three acceptance criteria. This change starts each with a tested boundary. The register is not yet available to tenants.

| Criterion | Implemented | Remaining |
| --- | --- | --- |
| Independent verification and replay | [Shared Rust policy](../../crates/policy-core/src/formalities.rs) decides create, assign, attach, request review, verify, waive, cancel and correct. A receipt records the actor, command, timestamp and resulting revision. Tests cover two distinct principals, evidence pins, invalidated access, revision conflicts and replay. | Persist obligation, occurrence and receipt rows through scoped reducers in one transaction. Exercise an actual second authenticated reviewer and reload through the API. |
| Accounting bridge and migration | [Accounting](../../spacetimedb/src/accounting/tax_management.rs) blocks linked updates, completion, waiver and deletion. The web action predicates use the same restriction when a link is visible. The offline preview preserves source IDs and dates. | Create the typed relation, enforce uniqueness, apply a reviewed mapping and test undo and retries. The existing public create command still rejects supplied links. Only a test fixture seeds a linked row directly. |
| Isolation and reconstruction | The policy rejects foreign scope, invalid assignment, self-review, missing or different file versions and revoked evidence. The preview rejects mixed organizations. | Wire live permissions and version lookup, private history, reconstruction, generated reads and commands, realtime invalidation, the register UI and end-to-end access checks. Serialization tests do not establish database recovery. |

## Storage integration contract

Use the trusted actor, company membership and authorized operation to build `Authority` inside the reducer. Never deserialize authority from a command. Resolve the active file version, checksum, scope and current read permission before attachment and again on request, decision and retry. The proposed identifiers for a create operation must be reserved or resolved on the server, including on replay.

Look up the request by organization, company, actor and request ID and the current projection by the complete occurrence key. Execute `decide` against those rows. On `Append`, write the immutable receipt, current projection, tax link if applicable, business history and reconstruction changes atomically. On `Replay`, return the original revision and skip every write. Return a conflict for a reused key with different inputs or stale revision. Recheck access for subsequent reads. Corrections advance the revision and require fresh proof.

## Reproduce the checks

```sh
cargo test --locked -p lumiere-policy-core
python3 -B -m unittest scripts.tests.test_formalities_baseline scripts.tests.test_formalities_migration_preview
python3 -B scripts/formalities_migration_preview.py scripts/tests/fixtures/formalities/baseline.json --organization 41
```

Run the [Phase 0 regression runner](tenant-formalities-phase-0.md) on a fresh module to include the new reducer case and web action checks.

For the preview use a private, authorized organization export at one checkpoint. In addition to the baseline relations include the company's inventory, explicit nullable `tax_obligation_id`, UTC-offset due timestamps and normalized fiscal dates. The sample flags deadlines 101 and 102 as possible duplicates, 103 as a candidate in another company, and 104 for missing company and period. A legacy completion always needs separate proof. Deleted and previously linked rows are excluded. The utility has no apply mode.

## Local verification

The Accounting guard build (SHA-256 `9b3071e9cd2475f64a204f42151b5f8d4935c8f684251aa51d8eab3525ad60cd`) passed all nine Phase 0 reducer suites on a fresh `formalities-p1-guard` database. All 42 web action and document tests passed. The linked-row regression denied edit, complete, waive and delete and positively exercised standalone completion. Separate checks passed for all 36 policy tests, including seven new formalities cases, and eight baseline and preview tests. The combined SpacetimeDB module also passed `cargo check --locked --offline --target wasm32-unknown-unknown --manifest-path spacetimedb/Cargo.toml`. The policy tests use trusted synthetic inputs. They do not prove an authenticated API flow.
