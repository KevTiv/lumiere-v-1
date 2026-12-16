# Reviewed rules and scheduled duties

This is the Phase 2 and Phase 3 implementation record for [the formalities plan](https://github.com/KevTiv/lumiere-v-1/pull/589). The dates in the examples are synthetic acceptance fixtures. A tenant must confirm its registration, official source, holidays, local cutoff and approval policy.

## Configuration and approval

Open **Formalities → Rules, previews and scheduling** with an active company. Choose a reviewer and either use guided setup or import [a v1 template](../schemas/formality-example.json). The [portable schema](../schemas/formality-pack-v1.json) keeps aliases separate from [local bindings](../schemas/formality-bindings-v1.json). The Rust decoder also enforces the limits, identifier grammar, cross-field relationships, unique keys, expression depth and range semantics that JSON Schema alone cannot enforce.

- A template has 1–16 distinct rules. Each has exactly one date source. The grammar accepts typed equality, inclusive integer thresholds and ranges with units, and nested all/any groups. Missing, mistyped or unit-incompatible inputs are unknown. Predicates cannot reference another computation or execute code.
- Map role aliases to active local identities, source aliases to the proposer's current eligible document and version, and calendar aliases to versioned holiday sets. The editor's guided example uses a weekday calendar. Fact histories are ordered by effective date. They resolve as of the period end or event date. An absent term end or unknown registration creates a review item on the draft. There is no inferred term.
- The tenant template provides the base settings. Local country defaults replace the due policy. A company can override a nonbinding policy. The review covers these settings and their provenance. Changing a binding country policy or overriding it with a different value blocks activation. These are tenant-reviewed inputs, with no bundled legal certification.
- The proposer needs formality administration and document access. All reviewers in a pack must resolve to the same independent person. Each owner and optional backup must be eligible. First activation of a built-in template also uses the existing Workflow create, write and publish checks. Explicit workflow bindings must point to a compatible published company version.
- Every import creates a draft. Export includes only the portable template. The Harness tool `formality_preview` accepts the template as the JSON string `configuration` and optional local test facts, events and calendars as a JSON string `simulation`. It returns portable JSON and a preview. It requires the caller's tool allowlist and skill execution authority. No tool can use this preview to approve or activate. Production mutation uses `erp.change_formality_rule` under the signed-in actor.
- Save and inspect dates, reasons, removed keys, owner changes, missing facts, effective values and hashes. Approval and activation require the current revision and proposal hash, including company, proposer, reviewer, template, resolved pins, bindings and preview. Editing supersedes the pending approval. A prior active template can be copied into a new draft with a reference to the original revision.
- Suspend stops new generation while leaving existing obligations and their evidence intact. Replacing a schedule rechecks open work by stable rule and period or event key. Completed work is preserved. Conflicts with an in-review case, attached proof, a manual extension, period boundary or workflow version require review.

## Calculation order

1. Compute boundaries from the original anchor. A quarter spans three months. A fiscal year begins at the chosen fiscal anchor. The next boundary is exclusive. A monthly step of three beginning February 1, 2028 ends April 30 and July 31. Calendar arithmetic clamps short months by default. Strict and last-day policies are explicit options.
2. Check the effective interval and evaluate facts as of the inclusive end. Apply the signed calendar-day or working-day offset to that end or to the event date.
3. Apply an explicit replacement date, then extension days and the prior or next working-day rule. Combine the adjusted date with the local cutoff in the selected IANA zone. An overlap requires earlier or later. A gap requires next-valid. Otherwise the proposal is blocked.
4. Save the UTC instant, calculation trace and hash. A reviewer sees the same evaluator that the worker uses. The internal target and reminders use elapsed 24-hour offsets before the cutoff. The legal instant remains authoritative when a viewer changes time zone. Snoozing changes only pending reminders. Extending an open duty requires administration, a reason, a later cutoff and an eligible document version. Linked legacy deadlines keep their Accounting controls.

## Scheduler and delivery

The existing workflow worker uses its organization-scoped service token. It reads a bounded batch of due jobs and sends `erp.run_formality_job` with a job ID, revision and claim/finish flag. The worker cannot provide a workflow ID or a decision. A claim expires after 60 seconds. A stale revision cannot commit over a newer lease. Three failed attempts lead to quarantine for a schedule or a dead letter for delivery.

A cursor evaluates up to three eligible periods per transaction. The horizon opens 30 days before the earliest reminder or internal target. The occurrence, initial immutable receipt, pending singleton workflow start and reminder keys commit together. The key of a reminder includes the occurrence, schedule generation, offset, channel and recipient. The current implementation delivers to the private in-app inbox. Its timer and receipt are the same durable row. No external email, SMS or third-party delivery is enabled.

The two built-in templates use a constrained published start-to-resolution graph. The occurrence carries the human work and independent proof decision. The workflow service cannot signal that graph through the general manual start or decision path. The current assignee, case state, consent and source are checked before delivery. Reassignment supersedes pending keys, and terminal decisions cancel pending reminders. A backup can see an escalation without gaining document access.

Tasks, Approvals, Calendar, Accounting, Overview and the register read the same authorized occurrence. Calendar does no recurrence expansion. The optional Harness briefing uses the authenticated register and includes only open duty IDs, states and dates. Turning off AI leaves the workflow worker and application views operational.

## Reference dates and Harness interchange

To preview the [sample rules](../schemas/formality-example.json) without activating them, use the contents of that file as the `configuration` string. Use the following JSON as the `simulation` string in `formality_preview`. No local user, document or workflow identifier is needed.

```json
{
  "calendars": {"fixture/kigali/v1": {"version": "v1", "holidays": []}},
  "facts": {
    "registration.active": [{"since": "2027-01-01", "value": true}],
    "registration.cycle": [{"since": "2027-01-01", "value": "monthly"}],
    "agreement.autoRenews": [{"since": "2027-01-01", "value": true}]
  },
  "events": {"agreement.termEnd": "2028-12-31"}
}
```

[Policy tests](../../crates/policy-core/src/formality_rules/tests.rs) check these values.

| Change to the fixture | Expected result |
| --- | --- |
| Monthly, 15 calendar days after period end | February 29 is due March 15 at 15:00 UTC. March 31 is due April 17 at 15:00 UTC. |
| Add April 17 to the reviewed holiday set | The March cutoff moves to April 18 at 15:00 UTC. |
| Anchor on February 1 and set the monthly step to 3 | The first two periods end April 30 and July 31. |
| Set notice to 60 or 90 days before December 31 | The decision falls on November 1 or October 2, respectively. |
| Remove the term end | The notice has a missing fact and no inferred cutoff. |

Import the returned `configuration` into the editor and provide local bindings separately. Compare the dates across simulations. Compare hashes only when all resolved inputs, including local bindings, are identical.

## Reproduction

Run against disposable local services only. Start the server on localhost port 39171 or pass `--port` to each Python command. Use SpacetimeDB 2.8.2 with the development reducers enabled and the generated contracts for this branch. Follow the [Phase 1 setup](tenant-formalities-phase-1.md#reproduce-locally). Pass the compiled API library test executable as `API_TEST` and the development module as `WASM`.

```sh
cargo test --locked -p lumiere-policy-core -p lumiere-codegen
CONTRACTS_STAGING_DIR="$PWD/.contracts-staging" cargo test --locked -p lumiere-codegen current_canonical_handoff -- --ignored
python3 -B scripts/generate-formality-types.py --check
cargo test --locked -p ai-gateway --bin gateway -- formality briefing tools::registry::
python3 -B scripts/test-formalities-register.py "$WASM" --api-test "$API_TEST" --scheduling
python3 -B scripts/test-formalities-register.py "$WASM" --api-test "$API_TEST"
```

The scheduling scenario uses fresh identities, a protected source, two competing pollers using the same scoped service principal, real lease expiry and the authenticated HTTP routes. It deliberately waits for expired claims. PostgreSQL migration 69 adds the mutable job table and the partitioned revision history. The release workflow publishes the matching browser and server contracts. Regenerate the schemas after changing the Rust types with `WRITE_RULE_SCHEMA=1 cargo test -p lumiere-policy-core schema_is_current`, then run `python3 -B scripts/generate-formality-types.py`.

## Local acceptance record

| Area | Observed result |
| --- | --- |
| Rules and case transitions | 46 policy tests passed, including schema compatibility, uncertainty, time-zone gaps and overlaps, reference dates and simulator parity. |
| Review and activation | The live module rejected missing facts, self-approval, a stale proposal hash and a competing pack. Replaying activation produced one schedule. |
| Worker recovery with Harness disabled | Two scoped pollers read the same cursor. The three missed months produced three open cases, three singleton workflow instances and three private delivery receipts after an abandoned claim expired. Stored dates, traces and hashes matched the preview. |
| Review and reminder changes | A reviewed amendment retained the occurrence IDs. Extension without eligible evidence failed. Acknowledgement and snooze preserved the new cutoff. Evidence requests, return, resubmission, early verification, reassignment, opt-out and suspension passed. A locked source exhausted three delivery leases and escalated to the backup with no further receipt. |
| Application | Authenticated HTTP reads and command replay passed on the disposable module. All 48 focused web tests and the focused strict TypeScript check passed. Chromium exercised guided setup, review and activation with simulated sessions and responses. The time-zone and reload checks used the shared view functions. |
| Harness | All 11 selected gateway tests passed, including template interchange, permission filtering and actor-scoped briefing input. No external model or notification provider was used. |
| Regression | All nine accounting, document and workflow reducer suites and eight baseline and migration checks passed. The manual register recovered its IDs, receipts and tax link in another local database. |
| Contracts | All 150 code generation tests passed, including the staged durable handoff. The final live schema matched the generator input after accounting for ordering of column defaults. Storage ownership, migration ledger, release compatibility and changed-file Rust formatting checks passed. |
| API and migrations | The full API library suite passed 1,375 tests with 14 ignored by default. The poller and HTTP tests ran separately with local services. All 47 migration checks passed against PostgreSQL 18. |

The browser types and the API's schema, projection and reconstruction manifests came from the local candidate build for the final suite. Version 0.3.201 predates the new operations and tables. Its projection manifest cannot satisfy the updated storage inventory. The release workflow publishes and pins the matching contracts. Use that release together with migration 69 before enabling the scheduler.
