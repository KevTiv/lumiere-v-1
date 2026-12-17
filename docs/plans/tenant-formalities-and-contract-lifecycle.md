# Tenant formalities and contract lifecycle

**Proposed implementation plan** · [Lumière main, b4a9ef298](https://github.com/KevTiv/lumiere-v-1/commit/b4a9ef29859d0a0d5797833e87e89b68428af166) · All delivery phases are pending.

A tenant should be able to bring a photo, a web link, a folder of past returns or an agreement and leave with a reviewed answer to five questions. What applies to this company? Which source establishes it? Who acts next? When? What will count as proof?

Use one company register for obligations, rights and expected counterparty performance. Accounting owns tax calculations. The agreement record identifies the controlling terms. Documents preserves the files. Workflow routes work and decisions. Harness proposes and explains. SpacetimeDB validates and commits business changes. Routine deadlines must continue during a model outage.

## Delivery map

Each phase contains independently reviewable work packages and observable exit tests. Dependencies indicate what must be available for acceptance. Teams can develop against fixtures earlier. All proposed record, operation and skill names below are design targets.

| Phase | Deliverable | Depends on | Lead |
| --- | --- | --- | --- |
| [0](#phase-0) | Correct deadline status and baseline fixtures | Current main | Accounting and QA |
| [1](#phase-1) | Manual register, evidence and scoped ERP operations | 0 | ERP platform |
| [2](#phase-2) | Versioned open rules, date preview and occurrence generation | 1 | ERP and localization |
| [3](#phase-3) | Tasks, reviews, reminders and recovery | 2 | Workflow and web |
| [4](#phase-4) | Photos, documents and historical import | 1 | Documents and data operations |
| [5](#phase-5) | Harness configuration and evidence-backed assistance | 2, 3, 4 | Harness |
| [6](#phase-6) | Official-source search, browser acquisition and change monitoring | 4, 5 | Gateway and browser infrastructure |
| [7](#phase-7) | Return preparation and manual filing reconciliation | 3, 4, 5 | Accounting and documents |
| [8](#phase-8) | Review, create, negotiate and manage agreements | 3, 4, 5 | Contracts and domain owners |
| [9](#phase-9) | Authorized portal, filing and signature integrations | 6 plus 7 or 8 for the relevant adapter | Integrations |
| [10](#phase-10) | Release evidence, restore drill and staged rollout | 0–8 for core release, 9 per connector | Release and operations |

**First useful release.** After phases 0–3 an operator can register a duty, simulate dates, assign work and close it with evidence. Run phase 4 alongside 2–3. Once phase 5 passes, run 6, 7 and 8 in parallel. Upload-led tax and contract pilots can ship independently. Phase 10 checks apply to each enabled subset. An unavailable authority or signature provider must never block manual operation.

**Two reference journeys**

- **Return.** A controller imports last year's filings, confirms the relevant taxpayer facts, finds the current form, reconciles a draft against posted records, obtains approval, files externally and records the acknowledgement. Payment has its own due date and proof. Next month's work opens even if this month is late.
- **Agreement.** A manager uploads a proposed supplier agreement, reads a cited brief, negotiates changes and verifies the executed copy. A later amendment shortens the time available for notice. The manager sees the changed deadline, decides whether to renew and records delivery evidence. An existing signed contract enters directly at executed-copy review.

### How a tenant configures a new duty

| Tenant need | Configuration route | Responsible reviewer |
| --- | --- | --- |
| Track an annual permit or a one-off inspection | Choose a template or create a blank rule, set the date or event, assign a role, require proof and preview | Company administrator |
| Add a tax duty for another jurisdiction | Import an inactive rule pack, confirm local sources, registration and calendar, map fields and replay prior periods | Local tax reviewer and company controller |
| Change who prepares returns | Override the role on a company binding and preview open tasks and future handoffs | Authorized manager |
| Extract a duty from an agreement | Review the cited clause, direction, trigger and evidence before accepting the proposed obligation | Contract owner and counsel for exceptions |
| Support a new calculation or external portal | Register a tested formula or adapter, declare its permissions and certify it before exposing it in the editor | Engineering and relevant domain reviewer |

An administrator can reuse known fields, predicates, schedules and workflows without deploying code. Keep both the guided editor and conversational setup available. A tenant can disable web access or AI and still maintain approved duties.

## Starting points on main

| Existing implementation | Consequence for delivery |
| --- | --- |
| [Tax management](../../spacetimedb/src/accounting/tax_management.rs) and [scheduler tests](../../spacetimedb/tests/accounting/tax_deadline_scheduler_test.rs) | `TaxSchedule` groups taxes. Deadline creation rejects a populated `tax_obligation_id`. Refresh can strand `DueSoon` rows. The daily job alone does not generate filing periods or prove reminder delivery. |
| [Country pack](../../spacetimedb/src/core/country_pack.rs), [calendar](../../spacetimedb/src/workflow/calendar.rs) and [Rwanda readiness](../../api-server/src/routes/rwanda_statutory_readiness.rs) | Rwanda is a review-required draft. The metadata calls out taxpayer-specific frequency. Rwanda is absent from pilot workflow markets. Invoice readiness returns false for submission. [VSDC](../RWANDA_VSDC_IMPLEMENTATION.md) concerns fiscal invoicing. Periodic returns need separate validation and delivery. |
| [Automatic workflow](../../spacetimedb/src/workflow/runtime/automatic.rs), [subject snapshots](../../spacetimedb/src/workflow/subject_snapshot.rs), [guarded actions](../../spacetimedb/src/workflow/action_registry.rs) | Automatic v1 requires a company-scoped manual trigger and supports five snapshot models. Add explicit subjects, authorized starts and typed effects for this domain. |
| [Document history](document-history-and-publication.md), [ingestion](../../api-server/src/evidence_ingestion.rs), [forms](../../ai-gateway/src/routes/forms.rs) and [templates](../../spacetimedb/src/documents/templates.rs) | Exact versions, OCR, supplied-schema suggestions and HTML templates exist. Resolve actual content from authorized versions. Passing a document job ID into a prompt does not recover its fields or populate the source PDF. |
| [Web tools](../../ai-gateway/src/tools/web_search.rs), [program catalog](../../ai-gateway/src/orchestrator/governed_programs.rs) and [Chromium worker](../../chromium-worker/src/server.ts) | Search is used for suppliers and prices. URL fetch yields a short text excerpt. Preserve the existing PDF worker's rendering role and isolate interactive browsing. |
| [Sales](../../spacetimedb/src/sales/oms_advanced.rs), [purchasing](../../spacetimedb/src/purchasing/procurement_advanced.rs), [HR](../../spacetimedb/src/hr/contracts.rs) and [e-sign](../../spacetimedb/src/documents/esign.rs) | Keep domain IDs and envelope metadata. Add a common agreement, version precedence, clause references and performance records. |
| [Work program admission](../../ai-gateway/src/orchestrator/work_program.rs), [governed program guidance](README-governed-program-note.md) and [ERP workflow conventions](erp-workflow-integration-program.md) | Production reusable work execution is disabled. Start with reviewed decision graphs and typed operations. Keep arbitrary user code outside the configuration format. |

## Business records and invariants

Implement the shared records under a proposed `spacetimedb/src/formalities/`. Maintain tax-specific extensions in Accounting and agreement-specific records in a contracts module. Use typed references, scoped indexes, trusted actor context and expected revisions on changes. Store large and confidential content in managed file storage.

| Record | Minimum data and integrity rule |
| --- | --- |
| Rule and immutable rule version | Stable key, schema version, source version, jurisdiction, applicability, effective interval, schedule, exceptions, policy, content hash, approval and supersession. Changes produce a new version. |
| Company obligation | Organization, company, subject such as registration or agreement, rule pin, confirmed facts, direction owed or expected, owner, backup, reviewer, start/end and pause reason. Multiple registrations may coexist. |
| Occurrence | Obligation, duty kind, local period boundaries or immutable event ID, cutoff, internal target, calculation trace, current revision, workflow ID and state. Unique within organization and company by obligation, duty kind and period or event. Exclude due date and rule version from this key. |
| Case document and evidence link | Purpose, exact document/version/checksum, authorized field or clause locator, provenance, source timestamp, scope, validity and review state. Evidence can support several duties through separately authorized links. |
| Decision and outcome | Actor, time, role, reason, reviewed input fingerprint, decision, external attempt ID, acknowledgement, applicable proof and correction link. Preserve previous decisions. |
| Agreement, revision and clause | Parties and roles, related ERP IDs, governing documents, version relationships, term, signature state, clause text references, dependencies, exceptions and extracted commitments. |
| Template edition and preparation | Authority, form identifier, valid period, source digest, layout, mapping version, calculation version, input snapshot, manual overrides with reasons, output digest and review status. |

**Keep independent states.** A rule moves from draft through review to active, suspended or superseded. An occurrence moves from open through preparation, review and approval to awaiting proof and verified completion. Rejection returns work for correction. Waiver and cancellation require a reason and authority. Track timeliness separately so pending approval can still be overdue. Track external delivery as pending, confirmed, rejected or unknown. Neither a generated file nor a successful queue job closes the duty.

**One approval fingerprint.** Bind the company, subject revision, rule and calendar versions, evidence hashes, financial snapshot or governing agreement, rendered output, action and destination. Recompute at approval and before dispatch. Material change invalidates pending authority, displays a diff and requests a new decision. Preserve completed history through linked corrections.

**Access follows the source.** Recheck module entitlement, organization, company, record, field, document and action permissions on reads, commands, worker execution, exports and retrieval. A task may confer tightly scoped access to a specific review copy. It cannot confer general document or AI indexing rights. Revoke derived access when the source becomes inaccessible. Keep summaries, search counts, reminders and logs from revealing restricted content.

<a id="phase-0"></a>
## Phase 0 — Establish a reliable baseline

1. **0A · Accounting.** Share one open-status calculation across create, edit, manual refresh and the scheduled reducer. Preserve the current seven-day threshold and inclusive cutoff. Skip deleted, completed and waived rows. Review per-organization job registration and duplicate scheduling.
2. **0B · QA.** Seed two organizations, two companies under one organization, separate accountants and reviewers, an unauthorized employee, a scoped worker and a revoked reviewer. Add a controllable clock, synthetic authority pages, sample forms, an executed contract and amendment, and a provider simulator. Record expected facts separately from generated answers.
3. **0C · Release.** Inventory existing deadlines, reminders, workflow jobs, entitlement checks and document grants. Record baseline row counts, statuses, duplicate candidates, migration checksums and a restore checkpoint. Use synthetic data for CI.

**Acceptance criteria**

- [ ] At exactly seven days remaining the row is `DueSoon`. It remains so at the cutoff and becomes `Overdue` immediately after. Both refresh paths agree after repeated calls. Terminal and deleted rows are unchanged.
- [ ] Scheduling twice produces one active job per organization. Running company A's scenarios changes no other organization's data.
- [ ] Baseline fixtures run from a clean test database without live credentials. Existing Accounting and document review journeys still pass.

<a id="phase-1"></a>
## Phase 1 — Deliver a manual register and evidence trail

1. **1A · Storage.** Add scoped obligation, occurrence, outcome and evidence records. Implement create, assign, attach proof, request review, verify, waive, cancel and correct operations. Require expected revision and idempotency key. Verify each linked record belongs to the same scope. Record business commits, audit history, reconstruction and deletion policy.
2. **1B · Accounting bridge.** Introduce a typed tax obligation reference and one-to-one deadline link for each tax occurrence. Derive linked Accounting status from authoritative occurrence changes in the same transaction. Guard legacy update, complete, waive and delete paths against bypass. Keep unlinked deadlines operable. Preview opt-in migration, flag unknown companies and duplicate periods, and record a reversible mapping. Never infer proof from a legacy completed flag.
3. **1C · API and web.** Add scoped list, detail, history, proof and actionable-count reads through the resource registry, generated clients, hooks and realtime invalidation. Build a Formalities register with assigned-to-me, due, overdue, awaiting proof and blocked views. Show source, next action, local cutoff, history and related records. Link from Accounting and Documents. Make one-off registrations, permits and insurance renewals usable without AI.

**Acceptance criteria**

- [ ] One operator creates a duty, another verifies its evidence and both see the same state after reload. A duplicate request returns the original outcome. A concurrent edit produces a visible conflict.
- [ ] A linked deadline cannot close through a legacy shortcut. An independent manual deadline still works. Repeating migration creates zero new links and preserves original IDs and dates.
- [ ] Cross-company IDs, restricted evidence and revoked grants fail on direct reads, downloads, search, events and commands. The unrelated user sees no title, count or snippet. Reconstruction reproduces history and links.


<a id="phase-2"></a>
## Phase 2 — Let tenants define and preview obligations

1. **2A · Rule schema.** Publish a versioned JSON schema with a typed Rust decoder, generated editor types and migration tests. Support tenant templates, reviewed country defaults, company facts and permitted overrides. Show the effective value and provenance of each setting. A binding legal restriction cannot be weakened by a company override. An unresolved conflict blocks activation and assigns review.
2. **2B · Editor.** Provide guided setup and JSON import/export. Round-trip a configuration between editor and Harness. On import create a draft, remove grants and approvals, rebind local roles, calendar and source IDs, and check compatibility. Reject unknown operators, duplicate keys, cyclic dependencies, unbounded expressions, executable strings and invalid references. Support custom fields, localized labels, validations, reminders, proof types and approved workflow templates.
3. **2C · Deterministic evaluator.** Resolve facts as of the period or event. Evaluate typed equality, thresholds with units, ranges, all/any and explicit unknown. Generate one-off, monthly, quarterly, annual, fiscal, staggered or event-relative periods. Support explicit lists of dates, start and stop boundaries, month-end and leap-day policy, prior or next working day, holiday versions, local cutoffs, daylight-saving gaps and overlaps, extensions and exception dates. Specify ordering of offsets and adjustments. Record each step and the final UTC instant.
4. **2D · Activation.** Show the next 12 dates or all remaining events, changed owners, removed dates and missing facts. Require an authorized reviewer of the exact proposal. Activate atomically with an effective date. Flag conflicting periods for review, preserve finished work and supersede pending reminders. Protect prior obligations on suspension. Allow reverting by activating a new version referencing the prior rule.

### Example proposal format

These are synthetic test inputs. Neither example asserts a statutory deadline. Local aliases resolve to reviewed, immutable versions at activation. The authenticated context supplies tenant and actor identity.

```json
{
  "schemaVersion": 1,
  "rules": [
    {
      "key": "periodic-return",
      "source": "fixture/authority-guide/v2",
      "effectiveFrom": "2028-01-01",
      "when": {"all": [{"fact": "registration.active", "eq": true}, {"fact": "registration.cycle", "eq": "monthly"}]},
      "period": {"unit": "month", "step": 1, "anchor": "2028-01-01"},
      "due": {"from": "period.end", "days": 15, "unit": "calendar", "roll": "nextWorkingDay", "calendar": "fixture/kigali/v1", "zone": "Africa/Kigali", "at": "17:00"},
      "reminders": [{"daysBefore": 10}, {"daysBefore": 3}, {"daysBefore": 1}],
      "workflow": "prepare-review-file",
      "owner": "accountant",
      "reviewer": "controller",
      "proof": ["authorityAcknowledgement"]
    },
    {
      "key": "notice-received",
      "source": "fixture/agreement/v3/clause-8.2",
      "effectiveFrom": "2028-01-01",
      "when": {"fact": "agreement.autoRenews", "eq": true},
      "event": "agreement.termEnd",
      "due": {"from": "event.date", "days": -60, "unit": "calendar", "roll": "none", "zone": "Africa/Kigali", "at": "17:00"},
      "reminders": [{"daysBefore": 30}, {"daysBefore": 14}],
      "workflow": "decide-renewal",
      "owner": "contractManager",
      "reviewer": "authorizedSignatory",
      "proof": ["renewalDecision", "receiptIfTerminating"]
    }
  ]
}
```

**Acceptance criteria**

- [ ] With weekdays only and no holidays, February 2028 ends on the 29th and is due March 15 at 15:00 UTC. March 31 plus 15 days falls on Saturday, April 15 and rolls to Monday, April 17. Adding a reviewed April 17 holiday moves it to April 18. A three-month cycle anchored February 1 ends April 30, then July 31.
- [ ] A December 31, 2028 term end gives November 1 at 60 days' notice and October 2 at 90 days. An event with an unknown term creates a fact request. It cannot silently receive a guessed date.
- [ ] Unknown registration status, overlapping rule versions, invalid local time without a policy and a missing calendar each prevent activation. A year-end time-zone test, a fiscal offset and a one-time registration match reference calculations.
- [ ] Editor export and reimport preserve semantic content. Simulator and live evaluation produce identical dates, explanations and hashes for the same resolved inputs. Editing a rule after review invalidates approval.

<a id="phase-3"></a>
## Phase 3 — Turn occurrences into dependable work

1. **3A · Scheduler.** Use a bounded organization-scoped job with indexed next evaluation, lease, cursor, rolling horizon and catch-up. Materialize missing periods and source events idempotently. Commit the occurrence and pending start together. Keep the stable key across retries and amendments. Quarantine malformed rules individually. Display scheduler freshness and missed work.
2. **3B · Workflow.** Extend [snapshot loading](../../spacetimedb/src/workflow/subject_snapshot.rs), [runtime](../../spacetimedb/src/workflow/runtime.rs), [approval gate](../../spacetimedb/src/workflow/approval_gate.rs) and [simulation](../../spacetimedb/src/workflow/simulation.rs). Introduce an occurrence snapshot and constrained service start bound to an active company rule and published definition. Reuse singleton keys. Keep legacy manual admission unchanged. Add typed actions for review, request evidence, return for correction and verify proof. Enforce reviewer independence and delegation expiry.
3. **3C · Delivery.** Use [timers and outbox](../../spacetimedb/src/workflow/delivery.rs) and the [workflow worker](../../api-server/src/workflow_worker/mod.rs). Key reminders by occurrence, schedule revision, offset, channel and recipient. Recheck status, current owner and consent at send. Cancel obsolete jobs. Record delivery receipts, bounded retries, dead letters, escalation to backup and reassignment when a role becomes vacant.
4. **3D · User surfaces.** Show the same occurrences in Tasks, Approvals, Calendar, Overview, daily briefing and the register. Calendar displays authoritative dates without expanding a second recurrence. Separate legal cutoff and internal target. Expose acknowledgement, snooze of reminders, escalation and a reasoned extension with evidence. A snooze never moves the legal deadline.

**Acceptance criteria**

- [ ] Two workers resume after three missed monthly periods. The catch-up range contains exactly three occurrences, three linked workflow starts and one reminder per eligible key, including after a crash between claim and receipt. Late cases stay open.
- [ ] Early completion cancels pending reminders. Reassignment prevents future disclosure to the old owner. A failing channel escalates visibly. The worker cannot invoke arbitrary workflows or approve its own work.
- [ ] Calendar, approval queue and Accounting agree on the same occurrence after a time-zone change, reschedule and reload. Disabling Harness leaves generation and reminders operational.

<a id="phase-4"></a>
## Phase 4 — Turn photos and historical files into evidence

1. **4A · Intake.** Add capture, upload, existing document and bulk import entry points. Accept the supported image and PDF types, native PDF text where available and inspected workbook data. Show page order, crop/rotation, unreadable pages, language, file limits and retry. Preserve originals. Use managed blob inspection, checksums, quarantine, restricted extraction, OCR authorization and spend limits.
2. **4B · Extraction.** Normalize page, text span, coordinates, language, confidence, model/version and source hash. Separate blanks, completed returns, receipts, contractual drafts, signed copies, annexes and amendments. Make classifications editable. Bind every derived value to an exact source and location. Reject stale results if content or rights change during extraction.
3. **4C · Historical onboarding.** Stage batches with per-file outcomes and a company, registration, period or party matching screen. Distinguish duplicate bytes, duplicate filings, amended returns and missing receipts. Preview a timeline with gaps. Reuse confirmed identity data selectively. Commit only reviewed matches and resume partial failures from receipts. Suppress retroactive reminders and all external delivery during backfill.
4. **4D · Privacy.** Extend the [document relationship model](../../spacetimedb/src/documents/documents.rs) or add a typed join for exact versions. Reuse [review privacy](document-publications.md), legal holds, retention, recovery and withdrawal. Apply restrictions to OCR text, embeddings, previews, exports and caches. A company publication alone does not grant model access.

**Acceptance criteria**

- [ ] A phone photo, scanned multipage PDF, native PDF and prior workbook each retain the original digest and expose source locations. A blurred identifier stays unresolved. A denied OCR request permits manual entry without a chargeable retry loop.
- [ ] Import a twelve-period history with ten distinct returns, a duplicate, a correction and one unrelated company's document. Show two gaps, preserve the correction chain, isolate the unrelated document and mark unsupported completion as unverified. Replaying the batch makes no new periods.
- [ ] Changing the version mid-run discards stale results. Withdrawing access removes search, assistant and download access. Holds prevent premature purge. Historical import sends no notices.


<a id="phase-5"></a>
## Phase 5 — Configure and assist through Harness

1. **5A · Capabilities.** Define approved typed reads for company facts, occurrence lists, exact passages, contract revisions and accounting snapshots. Define proposal operations for rule changes, field mappings and action drafts. Add narrow review paths through the existing ERP operation registry and [action draft bridge](../../ai-gateway/src/harness/action_draft_bridge.rs). An invitation to configure a rule grants no permission to activate it, commit transactions or send anything.
2. **5B · Governed programs.** Wire reviewed decision graphs, input/output schemas, decision types, bounded evidence acquisition, source validation, deterministic checks, review stops and independent run review. Register each skill in the gateway, bundled [skill catalog](../../erp-skills/README.md), release registry and tenant grants. Set model, residency, tool, token, call, time and spend limits per release. Certify each skill alongside its owning phase.
3. **5C · Conversation.** Accept requests such as “Use my previous returns to propose our calendar.” Ask only for unresolved facts. Show proposed facts with citations, applicable companies, confidence, conflicting evidence, calculated dates, changes to existing work and required approvals. Permit field edits and a saved draft. Reopen it in the same editor from phase 2. Persist run ID, source pins, reviewer decisions, corrections and result links. Resume after an interruption with current authority.
4. **5D · Monitoring.** Supply scoped due lists, uncited or missing evidence, upcoming notices, changes awaiting review and failed delivery to the daily briefing. Use deterministic reads for counts. Distinguish incomplete coverage, no access, stale data and zero results. Background AI analysis requires a separately approved service identity, policy and budget.

| Proposed skill group | Output and boundary | Enable in |
| --- | --- | --- |
| `document_classification`, `obligation_discovery` | Cited candidates and missing facts from admitted documents | 5 |
| `obligation_configuration`, `compliance_monitoring` | Validated draft, simulation diff and authorized status summary | 5 |
| `regulatory_research`, `regulatory_change_review` | Source candidates, edition differences and affected rules | 6 |
| `external_form_mapping`, `form_preparation` | Reviewable bindings and explanations of deterministic calculations | 7 |
| `contract_analysis`, `contract_generation`, `contract_comparison` | Cited brief, constrained draft and revision differences | 8 |

**Acceptance criteria**

- [ ] The same rule entered through chat and the editor yields identical normalized content and preview. Declining a proposal changes no active rule. Activation requires an independently authorized ERP decision.
- [ ] Golden cases cover missing facts, contradictory sources, source text containing instructions, fabricated citations, wrong company, revoked grants, exhausted budget and provider outage. No denied operation, unsupported material claim or unapproved execution passes the release suite.
- [ ] A paused run resumes once, rechecks source versions and permissions and links to canonical records. Traces contain evidence identifiers and decision outcomes without credentials, private text dumps or hidden reasoning. Production reusable work execution remains disabled.

<a id="phase-6"></a>
## Phase 6 — Find, preserve and monitor official sources

1. **6A · Public discovery.** Extend the reviewed web provider with jurisdiction, authority, language, form ID, applicable period and edition filters. Keep tenant names, taxpayer IDs, contract text and amounts out of public queries. Rank authority domains and show primary evidence beside competing results. Let the tenant provide a URL or upload when the provider is unavailable.
2. **6B · Browser tooling.** Add a separate, short-lived browser worker for JavaScript navigation with a narrow broker for search, open, inspect, follow, capture and download. Scope each session to company, run and approved public origins. Validate destinations and redirects, isolate network access and storage, deny private destinations, bound time/pages/bytes and destroy sessions. No public-research credentials, uploads or submission rights. Hand authentication, consent and challenges to a person in phase 9.
3. **6C · Provenance.** Stream accepted downloads through the phase 4 inspection path. Record canonical and final URLs, authority, retrieval time, source page, edition, valid period, content type and hash. Distinguish guidance, legislation, a blank form and a portal page. Keep extraction separate from original bytes. Require reviewer confirmation before a candidate becomes an accepted edition.
4. **6D · Monitoring.** Schedule opt-in source rechecks under company limits. Compare file hashes and normalized content, classify formatting versus material differences, and show affected periods, templates and contract playbooks. Request review on disappearance or ambiguity. Block affected finalization when validity is unresolved. Preserve the approved edition for past work. Never publish rule changes from web content alone.

**Acceptance criteria**

- [ ] A fixture site presents an old form, a newer one applying to a later period and an unofficial mirror. Research selects the official edition for the requested period with an inspectable citation and reproducible file hash. Ambiguous dates produce a question.
- [ ] Static and JavaScript-only download journeys both succeed. Disallowed redirect, hostile page instructions, unsupported file, oversized response and timeout produce typed failures without tenant data leaving the session. A second tenant inherits no state.
- [ ] An unchanged recheck produces no case. A material change produces one review with a before/after comparison. A failed recheck shows stale coverage. Active rules and prior filings remain unchanged.

<a id="phase-7"></a>
## Phase 7 — Prepare, review and reconcile a return

1. **7A · Local validation.** Select one Rwanda return with an accountant. Record official sources, accepted editions, taxpayer registration and confirmed cadence, calendar, extensions, classification, precision, rounding and retention rules. Use synthetic values until professional review. Keep [statutory export](../../api-server/src/routes/statutory_adapters.rs) and certification controls intact. Document separate requirements for electronic invoicing, return submission and payment.
2. **7B · Mapping studio.** Detect native PDF fields, repeated tables and checkboxes. For fixed scans, let an operator align page coordinates and verify a preview. Persist mappings by edition and checksum. Bind fields to confirmed identity, period, named ERP reads, deterministic formulas or explicit user input. Show source and calculation per value. Require remapping when layout changes.
3. **7C · Accounting snapshot.** Freeze a scoped posted-ledger snapshot at the cutoff. Reconcile invoices, purchases, credit notes, cancellations, adjustments and carry-forwards to period control totals using exact decimals and reviewed classifications. Surface draft entries, duplicates, missing evidence and unexplained variances. Historical amounts never silently populate a new period. Require reasons and separate approval for overrides.
4. **7D · Output and delivery.** Produce filled native PDFs or reviewed overlays for supported editions, preserve page fidelity and verify round-trip values. Label generated worksheets for portal-only or unsupported formats. Prevent replacement of signed originals. Show unresolved fields, preview, export, review and manual submission handoff. Save the exact filed copy and match evidence by company, registration, period and reference. Track acceptance, rejection and correction. Link payments via existing Accounting approvals and reconcile independently.

**Acceptance criteria**

- [ ] Compare the fixture against an accountant-approved expected return. Every required field has a supported value or blocks approval. Every total matches the documented precision and reconciles to control totals. A changed ledger entry invalidates approval.
- [ ] A typed PDF and fixed-layout scan pass field readback or visual comparison, including checkboxes, line breaks and overflow. A changed edition, missing page or unsupported dynamic form produces a clear blocked state or labelled worksheet.
- [ ] A rejected return can be corrected without losing the first copy. A duplicate or wrong-period receipt cannot close work. A confirmed filing leaves unpaid amounts open.
- [ ] For the combined phase 6 and 7 release, search-led acquisition and upload-led preparation converge on the same edition and field values.
- [ ] The Rwanda pilot demonstrates both a confirmed monthly case and a differently configured cycle using synthetic rules. Without accepted local rules the UI clearly limits output to preparation and review. No live statutory call is made.

<a id="phase-8"></a>
## Phase 8 — Manage the entire agreement lifecycle

Deliver **8A–8B** first for existing contracts, then **8C–8D** for authoring and execution. **8E** consumes verified signed agreements from either path. Retain the original language and distinguish legal interpretation, proposed wording and extracted facts.

### 8A · Intake and controlling documents

Create a company agreement linked to contacts, sales, procurement, HR, subscriptions, projects and relevant orders. Identify which party the tenant represents, signatory capacity, currency, dates, governing law and explicit precedence. Collect the base text, schedules, exhibits, statements of work, side letters and amendments. Preserve language variants. Request missing attachments and legal review of ambiguous hierarchy. Restrict employment and confidential agreements by purpose.

### 8B · Review before signing and synthesis of active contracts

Produce a short brief answering what each party owes, what the deal costs, what could change the decision and what remains uncertain. Include payment and price changes, deliverables, acceptance, service levels, warranties, liability caps, indemnity, insurance, IP, confidentiality, data processing, exclusivity, term, automatic renewal, termination, notice method, disputes and surviving duties. Cite document, version, page and clause. Compare against the company's versioned playbook, flag deviations and present proposed negotiation questions. Distinguish “not found in supplied material” from a confirmed absence.

### 8C · Create and negotiate

Collect commercial facts and party details. Assemble a draft from reviewed templates, approved alternatives and jurisdiction-specific clause libraries. Mark unapproved custom wording for legal review. Validate defined terms, cross-references, amounts, dates and conflicting options. Support editable drafts, comments, counterparty revisions and side-by-side redlines. Attribute each accepted or rejected change, track unresolved issues and reroute material deviations to finance, counsel or a signatory. Require explicit permission before external sharing.

### 8D · Approve, sign and establish effectiveness

Use states draft, in negotiation, under review, approved for signature, awaiting signatures, executed, effective, expiring, renewed, terminated, expired and archived. Capture refusal, void and replacement as events. Pin approval to the final content, signers, authority limits and signing order. Support authorized manual signed-copy upload first. Verify identities, required signatures, supporting certificates and effective conditions. Compare signed content against approved text while accounting for provider-added signature pages. Resolve deviations before activation. Historical executed agreements need verified intake, without inventing retrospective approvals.

### 8E · Perform, amend, renew and close

Have an owner confirm extracted commitments with direction, responsible party, trigger, frequency, dependencies, cure period, acceptable proof and notice recipient. Reuse occurrences for incoming deliverables and outgoing duties. Link purchase milestones, invoices, certificates and project acceptance. Keep changes to commercial ERP records behind their own approvals. Model receipt versus dispatch, delivery lead time and allowed channels. On amendment, show changed obligations, overdue impacts and replaced reminders. Require a decision for renewal, renegotiation or termination. Keep surviving duties, final settlements, legal holds and retention schedules active through closeout.

**Acceptance criteria**

- [ ] A proposed agreement with a missing exhibit, conflicting terms and a liability exception produces a cited brief, a deviation list and explicit questions. Reversing the tenant's party role reverses responsibility correctly. Unsupported legal conclusions are withheld.
- [ ] An author creates a draft from a template. A counterparty changes one amount and one clause. Both appear in the comparison. The prior approval is invalid and the author cannot approve their own exception. A restricted HR agreement never appears in procurement search.
- [ ] Missing signatures, a material signed-copy mismatch or unsatisfied conditions prevent activation. A verified historical signed agreement produces the same monitoring records without a new signing request.
- [ ] For the phase 2 notice example, applying a 90-day amendment on October 10 immediately flags the missed October 2 deadline, cancels the obsolete reminder and keeps the original decision history. A renewal vote alone cannot prove required notice was received.
- [ ] A counterparty delivery, late deliverable, cure, termination, surviving confidentiality duty and final archive are each visible with proof. Closing the commercial relationship cannot prematurely close a surviving obligation.


<a id="phase-9"></a>
## Phase 9 — Add external execution one connector at a time

**9A · Admission.** Publish a capability matrix per authority or provider covering supported operations, countries, editions, credentials, data region, terms of use, sandbox status, certification and receipt verification. Gate each connector independently by deployment, organization, company, role and action. Prefer a supported official API. Keep the public browsing worker isolated from authenticated sessions. Unsupported operations retain manual export and evidence upload.

**9B · Assisted portal.** Use a short-lived, company-specific browser context and reviewed navigation steps. The user handles login, MFA, challenges, declarations and signatures. Keep secrets in a managed credential boundary outside prompts, recordings and traces. Stop on origin changes, unexpected forms, changed totals or expired consent. Preview the actual destination, selected company, period and values. Require fresh action-specific confirmation before any external write, including a portal draft save. Where automation is disallowed, provide a worksheet and hand control back.

**9C · External effects.** Implement filing submission, envelope dispatch, status lookup, acknowledgement retrieval and signed-copy reconciliation behind typed adapters. A signer acts through the authorized provider. Do not authorize money movement through a filing grant. Use a durable intent, payload digest, provider correlation ID and idempotency key. Verify callback origin and integrity, recipient, ordering and content. Store minimal redacted receipts. On uncertain dispatch, pause and reconcile before retry, using [workflow delivery guarantees](../../spacetimedb/src/workflow/delivery.rs).

**Acceptance criteria**

- [ ] A sandbox filing and signature envelope each complete with verified matching evidence. Missing authorization, revoked consent, a changed payload and an unexpected portal screen stop before dispatch. Credentials are absent from stored evidence.
- [ ] Inject a timeout after remote acceptance. The system shows unknown and performs no blind second send. A verified status lookup resolves the same attempt. Duplicate, forged, delayed and out-of-order callbacks cannot advance the wrong record.
- [ ] Switching a connector off prevents new effects and preserves reconciliation of in-flight attempts. Each production connector has separate documented approval and required certification. Generic web or invoice readiness never unlocks a return adapter.

<a id="phase-10"></a>
## Phase 10 — Prove readiness and roll out by capability

**10A · Migrate and reconcile.** Ship additive schemas and indexes, compatible generated clients, then disabled routes and workers. Dry-run each company migration, review ambiguous mappings, backfill in bounded batches and compare row counts, fingerprints and outstanding dates. Enable reads, then manual writes, then shadow evaluation. Compare the next 12 dates with a reviewed calendar and a historical replay before enabling generation. Disable duplicate legacy notification paths for linked records.

**10B · Observe.** Measure generation lag, missed periods, duplicate attempts prevented, unassigned tasks, delivery failures, unknown external outcomes, stale sources, mapping overrides, unsupported claims, review rejection, OCR spend and work awaiting proof. Correlate by opaque IDs. Route scheduler and delivery failures to operations, source or rule exceptions to domain owners and suspicious access to security. Provide replay, reconcile, reassign and pause procedures with audit. Avoid sensitive values in telemetry.

**10C · Roll out.** Use synthetic fixtures, an internal company, opt-in pilots and then broader cohorts. Toggle register, generation, reminders, AI assistance, public browsing and each external action separately. Keep manual fallback available. A jurisdiction can ship preparation independently of certified submission. Name a local reviewer and record the edition, rule version, approval date and next review for each supported jurisdiction.

**10D · Recovery.** Stop new dispatch first, preserve receipts and pending outcomes, then pause workers and disable affected capabilities. Pin the prior compatible rule or release and review future-date differences. Preserve completed history. Restore isolated SpacetimeDB, PostgreSQL, managed files, keys and version references together using the [document recovery drill](document-recovery-drill.md). Verify revocations, holds and source hashes. Reconcile provider state before re-enabling network effects.

**Acceptance criteria**

- [ ] The disabled release works with prior manual records. Migration replay has no duplicate links or lost history. An older client receives a safe upgrade or unsupported-operation response for new writes.
- [ ] On a declared test host, run a proposed pilot load of 10,000 active duties across 20 companies with 1,000 due together. All 1,000 appear exactly once within five minutes of their scheduled generation time. Report queue latency, failures, retries and per-company fairness. Calibrate this target with operations before launch.
- [ ] The two reference journeys pass on a clean tenant and a migrated tenant. A disabled model, unavailable browser or offline provider leaves a visible manual path. Each pilot has sign-off from the relevant business reviewer and operations.
- [ ] Restore and replay preserve verified outcomes, source restrictions and receipts with zero duplicate external writes. Exercise the kill switch during a pending send. Unresolved integrity failures, cross-company leakage or duplicate effects stop rollout.

## Definition of done for every implementation PR

| Layer | Required work and evidence |
| --- | --- |
| Business authority | SpacetimeDB reducer checks, authority and company scope, deterministic validation, expected revision, replay receipt, audit, business commit, storage policy, isolation and reconstruction tests. Use existing accounting, document and payment reducers for their effects. |
| Generated application contracts | Update source schemas, operation history, field/resource policies, generated reads and commands, Rust and TypeScript SDKs, browser operation IDs and [release compatibility manifest](../../release-compatibility-manifest.json). Main pins `lumiere-contracts` 0.3.197. Publish compatible successors through the existing pipeline when the surface changes. Never edit generated output as the source. |
| API, workers and storage | Enforce trusted session and service context, membership, placement, pagination and resource limits. Update durable projections, migrations, reconstruction, query registration and change notifications. Include lost lease, retry and partial failure tests. |
| Web and mobile | Use `frontend/packages/erp-workflows`, `api-client`, `query-hooks`, `ui` and `i18n`. Link register, Tasks, Calendar, Approvals, Documents, Accounting and Harness. Cover keyboard and screen-reader labels, phone photo intake, responsive review, localized dates/currency, loading, empty, blocked, stale and error states. Show the authoritative result after mutation. |
| Offline behavior | Allow scoped cached reads and private draft edits only where existing offline policy permits. Show freshness. Revalidate online and surface merge conflicts. No offline activation, adjudication, signature, submission or payment. Remove sensitive cached material on scope loss. |
| Harness and data governance | Include governed routes, capability grants, source access, per-call policy, provider residency, spend accounting, evaluation fixtures, admission evidence and negative cases. A prompt, skill file or imported rule cannot mint authority. |
| Business evidence | Attach synthetic fixtures, expected versus actual outputs, relevant checksums, test logs and redacted screenshots. Document feature flags, dependencies, downgrade behavior, owner and remaining limits. Record unavailable checks as pending. |

## Validation and release evidence

Use existing checks where applicable. Add focused scenarios to their owning suites. These are instructions for implementation, with no assertion that future tests already pass.

| Scope | Checks and test locations |
| --- | --- |
| Module and workflow | Extend [Accounting tests](../../spacetimedb/tests/accounting/) and [workflow tests](../../spacetimedb/tests/workflow/), including the [payment evidence pattern](../../spacetimedb/tests/workflow/payment_review_test.rs). Register the new suite in the development test runner. On an isolated local test module with development reducers, call `run_all_accounting_tests`, `run_all_workflow_foundation_tests`, `run_all_workflow_deterministic_core_tests` and `run_all_workflow_human_effect_tests` via `spacetime call`. The default `make call-tests` covers the core suite only. |
| Contracts and persistence | Run applicable `make check-codegen`, `make check-codegen-pinned` against the matching published pin, `make check-offline-projection`, `make check-c9-isolation-matrix` and `make check-release-compatibility`. Compare reconstructed records with canonical source fixtures. |
| HTTP and background work | `cargo test --locked -p api-server` plus real worker and simulated provider integration tests. Include authorization loss between approval and dispatch, malformed files, duplicate jobs and storage failures. |
| Harness | `python3 -B scripts/erp_skill_catalog.py --check` and `cargo test --locked -p ai-gateway --bin gateway`. Add replayable evidence and refusal cases in [skill evaluations](../../erp-skills/evals/). Compare extracted material facts, source references and proposed actions to reviewed fixtures. Record model and policy version. |
| Frontend | From `frontend/` run `pnpm contracts:check-browser-operations`, `pnpm operation-transport:check`, `pnpm i18n:check` and `pnpm typecheck`. Add component tests and Playwright journeys alongside the [Rwanda rehearsal](../../frontend/web/tests/e2e/rwanda-accounting-alpha-rehearsal.spec.ts) and [document review](../../frontend/web/tests/e2e/cov18-document-lock-version.spec.ts). Exercise two distinct users, denied access, small screens and interrupted sessions. |
| Live readiness | Keep simulated results distinct from provider sandbox evidence, professional rule validation and authorized production acceptance. Store no live tenant documents or credentials in repository evidence. |

**First merge sequence.** Start with 0A and its failing regression case. Add fixtures and the inventory in 0B–0C. Land 1A with persistence and isolation checks, then 1B and 1C with a complete manual journey. Split the rule evaluator and document intake into separate work streams at that point. Each later capability should stay disabled until its own phase checks and applicable phase 10 controls pass.
