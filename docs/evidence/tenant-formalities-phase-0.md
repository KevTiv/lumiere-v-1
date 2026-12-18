# Formalities baseline and regression checks

The [delivery plan](../plans/tenant-formalities-and-contract-lifecycle.md#phase-0) starts from main commit `b4a9ef298`. Use a disposable local SpacetimeDB 2.8.2 instance. Test reducers create organizations and financial records. Keep them out of production.

## Repeat the acceptance run

From the repository root, with the Rust WASM target and web dependencies installed, choose a **new** local database name beginning with `formalities-`. Run a local SpacetimeDB server on the specified port.

```sh
LUMIERE_ENABLE_DEV_REDUCERS=1 cargo build --manifest-path spacetimedb/Cargo.toml --locked --target wasm32-unknown-unknown --profile ci-contracts
spacetime publish formalities-p0 --server http://127.0.0.1:39170 --bin-path spacetimedb/target/wasm32-unknown-unknown/ci-contracts/lumiere_v1.wasm --no-config
scripts/test-formalities-baseline.sh formalities-p0 39170
```

The runner uses the default development feature, the normal CI optimization level and a loopback endpoint. It never deletes or resets an existing database. Set `SPACETIME_CLI` to the CLI executable if needed. The unoptimized main build exhausted the local engine's per-call budget in `run_all_accounting_tests`. A partial run does not pass.

| Acceptance check | Evidence |
| --- | --- |
| Status boundaries | The Accounting suite seeds dates relative to a single reducer timestamp, from one microsecond past due through seven days plus one microsecond. It repeats manual and scheduled processing and checks that terminal, deleted and unchanged rows keep their update times. |
| Ownership and job replacement | The scheduler fixture reschedules one of two organizations and checks the other's job identity. The unique organization key prevents duplicates. A pending job must leave one successor due 24 hours later. A stale foreign deadline must remain untouched. |
| Compatibility | Run Accounting, all five document waves, Workflow foundation, deterministic core and human effects, the tax deadline web action tests and document web tests. The human effects suite exercises joint review and changed evidence. |

## Baseline inventory

```sh
python3 -B scripts/formalities_baseline.py scripts/tests/fixtures/formalities/baseline.json
```

Supply an authorized, single-organization JSON export in the [fixture shape](../../scripts/tests/fixtures/formalities/baseline.json). Normalize timestamps and enums consistently and include every listed table, even when empty. Use the same writer fence and checkpoint for SpacetimeDB and PostgreSQL document grants. The report hashes canonical sorted rows and reports grouped counts without row identities, grant text or document bytes. Migration checksums come from the checked-in [release manifest](../../release-compatibility-manifest.json). Compare these to the installed migration catalog before using an operational export.

The synthetic checkpoint `synthetic-2028-02-29T15:00:00Z` has four deadlines across two companies and one unassigned row among those four. One same-company, same-type period needs review. Equal periods across companies stay separate. The withdrawn publication is counted separately from active grants. The role and membership inventory records inputs to authorization. It cannot certify effective access. No tenant database or production backup was accessed.

Use [coordinated recovery](../plans/document-recovery-drill.md) for a real deployment checkpoint. Keep the export and the recovery identifiers private. The [fixture directory](../../scripts/tests/fixtures/formalities/) also contains an offline authority page, blank form, agreement, amendment and independent expected facts for later phases. The simulated provider tests lost replies and duplicate attempts without credentials.

## Local acceptance result

The optimized development module with SHA-256 `c0b460a8e5aa8610fc89ccef0e5e41ce9db9eacc223a33eddab9d9456ad2b8e5` passed on a fresh `formalities-p0-corrected` database. All nine reducer suites, 41 web checks and four fixture tests passed. The first optimized run exposed an obsolete ACC-RI-022 bank fixture. Both new-line requests now carry the full 42-unit residual so that only tenant scope differs. Production banking code is unchanged.

A direct read of `tax_deadline_status_job` before and 63 seconds after the first scheduled firing showed organizations 107 and 108 advance from jobs 3 and 2 to jobs 8 and 9 respectively, due the next day. Organization 109 retained its already advanced job 7. Both samples held exactly three rows. This supplements the reducer tests with an actual scheduler firing.

The release compatibility check, 14 tenant ownership checks and the static C9 matrix passed. These are local results. No browser end-to-end session, production restore or live C9 certification is claimed.
