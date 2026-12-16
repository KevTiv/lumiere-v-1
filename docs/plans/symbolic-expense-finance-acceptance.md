# Symbolic Expense Review — Finance Acceptance & Cross-PR Coordination

**Applies to:** PR #594 (`codex/symbolic-expense-continuation`), report key `expense_posting_review_v1`, symbolic design `monthly_expense_review_v1`, renderer version `private_expense_review_v1`.

**Status:** Pending Finance sign-off prior to enabling `LUMIERE_SYMBOLIC_EXPENSE_PILOT=true` for any internal pilot tenant.

---

## 1. Outstanding Finance Validation Requirements

Before activating the internal pilot in staging or production, Finance must review and formally approve each semantic rule and wording contract below.

### 1.1 Approved Summary Wording & Mandatory Notices

The private monthly expense summary binds a fixed three-block vocabulary (`posting`, `count_and_total`, `receipts`) with no free-form LLM generation. Proposed external layouts can only reorder these three blocks.

| Condition | Exact emitted wording (`api-server/src/reports/symbolic/binding.rs`) | Finance validation question |
| --- | --- | --- |
| Zero included company-currency lines (`expense_count == 0`) | `No included expense lines for this period.` | Confirm wording is acceptable when `excludedOtherCurrencyCount > 0` (the excluded-currency count is always displayed alongside the summary). |
| `posting` block — `missing_posting_count == 0` | `No posting evidence is missing.` | Confirm Finance accepts "no posting evidence is missing" for periods where expenses exist in `draft`/`submitted`/`approved`/`refused` (states that do not expect a posted journal entry). |
| `posting` block — `missing_posting_count == 1` | `1 expense lacks posting evidence.` | Confirm terminology ("lacks posting evidence" vs. "missing journal entry"). |
| `posting` block — `missing_posting_count > 1` | `{count} expenses lack posting evidence.` | Confirm plural wording. |
| `count_and_total` block — `expense_count == 1` | `1 expense line totals {total}.` | Confirm "expense line" (individual `hr_expense` row, not expense sheet) and unsigned/signed currency display accompanied by company currency metadata. |
| `count_and_total` block — `expense_count > 1` | `{count} expense lines total {total}.` | Confirm wording and that net/negative totals (e.g., `-0.05` from credit adjustments) are acceptable. |
| `receipts` block — `missing_receipt_count == 1` | `1 line lacks a receipt.` | Confirm wording when `missing_receipt_count == 0` (`0 lines lack receipts.`). |
| `receipts` block — `missing_receipt_count != 1` | `{count} lines lack receipts.` | Confirm whether `0` should remain `0 lines lack receipts.` or use an affirmative phrase. |

**Mandatory watermark & caveats (always rendered alongside summary and PDF):**

- **Watermark:** `EXPENSE POSTING REVIEW`
- **Caveat 1:** `"The month selects expense line dates. Workflow and journal statuses reflect the current source records."`
- **Caveat 2:** `"Amounts round each line to the company currency precision and summarize workflow states separately. Other currencies are counted and excluded from totals."`
- **Caveat 3:** `"Posting evidence requires a current posted journal entry linked through the expense sheet. The report does not measure reimbursement or closing ledger balances."`
- **Caveat 4:** `"Receipt checks apply to standard expense lines. The evidence table prioritizes exceptions and is capped at 50 rows."`

### 1.2 Workflow State & Exception Semantics

Finance must confirm the exact definitions enforced by `api-server/src/reports/expense_posting.rs`:

1. **Workflow states (`ExpenseState`):** Every included company-currency line is classified into one of six states: `Draft`, `Submitted`, `Approved`, `Posted`, `Done`, `Refused`. Each state is subtotaled separately in the full review and PDF.
2. **Posted evidence (`postedEvidenceCount`):** Count of included expense lines whose parent `expense_sheet` links to a currently `posted` `account_move` (`postedMoveId` present). Does **not** verify bank payment, employee reimbursement, or period-close ledger balances.
3. **Missing posting evidence (`missingPostingCount`):** Count of included expense lines in a state that expects posting (`Posted` or `Done`) that have no linked posted `account_move` (`postedMoveId` absent). Lines in `Draft`, `Submitted`, `Approved`, or `Refused` are **not** counted as missing posting evidence.
4. **On hold (`holdCount`):** Count of included expense lines currently flagged `onHold` (`hr_expense.policy_hold || hr_expense.fraud_hold` in `api-server/src/reports/service/expense_posting.rs`). Finance must confirm whether on-hold lines should remain included in `expenseCount` and `total` (current behavior) or be called out in a separate sentence.
5. **Missing receipt (`missingReceiptCount`):** Count of standard expense lines flagged `missingReceipt` (`hr_expense.line_kind == "Standard" && !hr_expense.has_receipt`; `Mileage` and `PerDiem` lines are exempt). Finance must confirm policy threshold/exemptions align with the source flag.
6. **Evidence table prioritization & cap (`MAX_EVIDENCE = 50`, `evidenceOmittedCount`):**
   - Supporting evidence rows appear in the standard review and protected PDF (never in the lightweight browser preview cache).
   - Rows with any exception (`missingReceipt || onHold || missingPosting`) are sorted ahead of clean rows, then ordered deterministically by `expenseId`.
   - Rows beyond 50 are omitted and counted in `evidenceOmittedCount`. Finance must confirm 50 rows is sufficient for monthly review PDFs or specify an audit-export escalation path.

### 1.3 Multi-Currency Rounding & Exclusion Rules

- **Company currency only:** Only expense lines denominated in the selected company's functional currency (`currency.currencyId`) are included in `expenseCount`, `total`, and per-state subtotals.
- **No implicit FX conversion:** Expense lines in any other currency are **never** converted using spot/historical rates inside this report. They are counted in `excludedOtherCurrencyCount` and surfaced in both the UI notice and PDF caveats.
- **Per-line rounding:** Each included line amount is rounded individually to the company currency's `minorUnitScale` (maximum `MAX_CURRENCY_SCALE = 6`) via IEEE round-half-away-from-zero (`f64::round` on scaled minor units) before summing in checked 64-bit integer minor units.
- **Precision overflow guard:** Any individual line or running total exceeding `MAX_MINOR_UNITS` (`9_007_199_254_740_991`, matching JavaScript `Number.MAX_SAFE_INTEGER`) fails closed with `422 Unprocessable` rather than silently losing precision.
- **Finance sign-off item:** Confirm per-line rounding (vs. sum-then-round) and strict exclusion of foreign-currency lines without FX translation match internal accounting review standards.

### 1.4 Cut-Off & Timezone Semantics

- **Local calendar month window:** The user manually selects a company, `YYYY-MM` month, and an IANA timezone (e.g., `Europe/Paris`). The report resolves `[YYYY-MM-01 00:00:00, next-month-01 00:00:00)` in that timezone, honoring DST transitions, and records exact UTC boundaries (`windowStartUtc`, `windowEndUtc`) and `cutoffLabel` in `sourceWatermark`.
- **Line-date membership vs. live status observation:**
  - `hr_expense` **line date** (`date`) determines whether an expense falls inside the selected month.
  - `hr_expense` workflow `state`, hold flags (`policy_hold || fraud_hold` → `onHold`), and receipt status (`line_kind == "Standard" && !has_receipt` → `missingReceipt`), together with `expense_sheet.account_move_id` linkage and linked `account_move.state == "Posted"`, reflect the **current live state** at `sourceWatermark.queriedAt` (`generatedAt`), not historical point-in-time snapshots as of month end.
  - Saving a PDF or confirming a proposed layout re-reads live records and therefore can differ from an earlier preview; original PDFs are immutable once saved and reopened by exact report ID.
- **Finance sign-off item:** Confirm that line-date selection paired with live posting/exception observation meets month-end close review expectations and does not mislead reviewers into treating the report as a frozen ledger trial balance.

### 1.5 Internal Pilot Sign-Off Criteria

All items below must be signed off before flipping `LUMIERE_SYMBOLIC_EXPENSE_PILOT=true` on any staging/internal pilot tenant:

- [ ] **Finance Owner — Wording & Caveats:** Approved all summary sentence templates, watermark text, and the four mandatory caveats.
- [ ] **Finance Owner — Exception & State Semantics:** Approved `missingPosting` (`Posted`/`Done` only), `holdCount`, `missingReceiptCount`, and 50-row exception-first evidence cap.
- [ ] **Finance Owner — Currency & Rounding:** Approved functional-currency-only aggregation, per-line minor-unit rounding, and explicit exclusion of foreign-currency lines.
- [ ] **Finance Owner — Cut-Off Semantics:** Approved local-timezone month boundary on expense line dates with live `queriedAt` posting/exception state.
- [ ] **Finance & Security — Staging Reconciliation:** Verified a seeded synthetic month in an isolated tenant against hand-calculated totals, missing receipts, missing postings, holds, and excluded-currency counts across both the standard preview and confirmed private PDF.
- [ ] **Security & Consent Governance:** Verified the three-layer consent workflow (Platform Operator endpoint registration with HTTPS issuer/audience and zero-retention check → Tenant Admin activation → Individual bounded ≤30-day grant and immediate revocation) and confirmed external clients receive zero ERP values, report execution rights, PDF bytes, or internal identifiers.

### 1.6 Deterministic Synthetic Finance Reconciliation Pack

> **Sign-off note:** The deterministic verification suite in `api-server/src/reports/symbolic/finance_pack.rs` proves the implementation matches every documented rule below on hand-calculable synthetic datasets. **Human Finance sign-off in §1.5 remains pending** and all sign-off checkboxes above remain unchecked until Finance completes its formal review.

**Reproduction command:**

```bash
cargo test --locked -p api-server --lib reports::symbolic::finance_pack
```

#### Scenario Matrix

| # | Test (`reports::symbolic::finance_pack::*`) | Synthetic Inputs (`EUR`, `currencyId = 978`, `scale = 2`) | Expected Counts & Totals | Exact Emitted Summary / Guard Outcome |
| --- | --- | --- | --- | --- |
| 1 | `canonical_multi_scenario_synthetic_month_reconciles_all_finance_rules` | 10 included lines across all 6 states (see ledger table below: per-line `10.005 + 10.005`, credit `-12.35`, posted/unposted `Posted` & `Done`, non-posting states without moves, `onHold`, `missingReceipt`) + 2 excluded foreign-currency lines (`hr_expense = 12`, `expense_sheet = 8`, `account_move = 3`) | `expenseCount = 10`, `total = 613.17` (`61_317`), `postedEvidenceCount = 3`, `missingPostingCount = 2`, `holdCount = 2`, `missingReceiptCount = 2`, `excludedOtherCurrencyCount = 2`, `evidenceOmittedCount = 0`; evidence order `["101","103","104","106","108","102","105","107","109","110"]` | `"2 expenses lack posting evidence. 10 expense lines total 613.17. 2 lines lack receipts."` (+ `WATERMARK` & all 4 caveats; `preview_context` omits itemized evidence) |
| 2 | `zero_included_lines_with_foreign_currency_exclusions_preserves_notice_and_caveats` | 0 included company-currency lines + 3 excluded foreign-currency lines (`hr_expense = 3`, `expense_sheet = 0`, `account_move = 0`) | `expenseCount = 0`, `total = 0.00`, all 6 state buckets `(0, 0)`, `excludedOtherCurrencyCount = 3`, `evidence = []` | `"No included expense lines for this period."` across all 6 block permutations (+ `WATERMARK`, all 4 caveats, and `excludedOtherCurrencyCount = 3` in `preview_context`) |
| 3 | `singular_plural_wording_matrix_and_all_six_block_permutations` | Five wording cases covering `0`, `1`, and `2+` (`0/1/0` posted, `0/1/0` draft, `1/1/1` credit `-0.05`, `0/2/1` draft+approved, `2/3/2` plural) plus all $3! = 6$ valid block permutations on a 3-line dataset (`missingPosting = 1`, `total = 123.45`, `missingReceipt = 2`, `excluded = 1`) | Exact singular/plural grammar at `0`/`1`/`2+`; all 6 permutations preserve `expenseCount = 3`, `total = 123.45`, `missingPostingCount = 1`, `missingReceiptCount = 2`, `holdCount = 1`, `postedEvidenceCount = 2`, `excludedOtherCurrencyCount = 1`, `WATERMARK`, and all 4 caveats | `0/1/0`: `"No posting evidence is missing. 1 expense line totals 42.50. 0 lines lack receipts."`; `1/1/1`: `"1 expense lacks posting evidence. 1 expense line totals -0.05. 1 line lacks a receipt."`; `0/2/1`: `"No posting evidence is missing. 2 expense lines total 99.00. 1 line lacks a receipt."`; `2/3/2`: `"2 expenses lack posting evidence. 3 expense lines total 123.45. 2 lines lack receipts."`; all 6 permutations match exact reordered sentences |
| 4 | `evidence_cap_prioritizes_all_exceptions_ahead_of_clean_rows_without_altering_totals` | 55 included lines: `1..=50` clean `Posted` (`10.00` each, linked posted moves) + `51..=55` high-ID exception lines (`20.00` each: `51` missing receipt, `52` `Submitted` on hold, `53` `Posted` missing posting, `54` `Done` missing posting, `55` `Posted` missing posting + missing receipt + on hold) | `expenseCount = 55`, `total = 600.00` (`60_000`), `postedEvidenceCount = 51`, `missingPostingCount = 3`, `missingReceiptCount = 2`, `holdCount = 2`, `evidence.len() = 50`, `evidenceOmittedCount = 5`; slots `0..5` are `["51","52","53","54","55"]`, slots `5..50` are `["1".."45"]`, clean lines `46..=50` omitted | `"3 expenses lack posting evidence. 55 expense lines total 600.00. 2 lines lack receipts."` |
| 5 | `dst_spring_forward_month_window_enforces_exact_utc_cutoff_boundaries` | `2026-03` in `Europe/Paris` (spring-forward on `2026-03-29`, 743-hour month): candidate line `1` at `2026-02-28T23:30:00Z` (`2026-03-01 00:30 CET`, `100.00`, posted) vs candidate line `2` at `2026-03-31T22:30:00Z` (`2026-04-01 00:30 CEST`, `250.00`, unposted) | Exact half-open UTC window `[2026-02-28T23:00:00Z, 2026-03-31T22:00:00Z)`; line `1` INCLUDED, line `2` EXCLUDED; `expenseCount = 1`, `total = 100.00`, `missingPostingCount = 0` | `"No posting evidence is missing. 1 expense line totals 100.00. 0 lines lack receipts."`; naive non-DST end boundary (`2026-03-31T23:00:00Z`) fails closed with `BindError::IncompleteSource` |
| 6 | `precision_overflow_and_invalid_scale_fail_closed` | Boundary `MAX_MINOR_UNITS` (`9_007_199_254_740_991`) vs `±90_071_992_547_409.92` at `scale = 2`, `NaN`, `±Inf`, `scale = 7`, running-total overflow, per-state subtotal overflow with safe grand total, and tampered envelope exceeding `MAX_MINOR_UNITS` | Exact `MAX_MINOR_UNITS` accepted (`Ok`); every overflow, non-finite input, or scale > 6 rejected without silent truncation | `to_minor_units` & `build_report` fail closed with `ApiError::Unprocessable(_)`; binder defense-in-depth rejects oversized envelope with `BindError::InvalidCurrency` |

#### Scenario 1 Hand-Verifiable Line Ledger (`2026-03`, `EUR` `scale = 2`, +2 Excluded Foreign-Currency Lines)

| `expenseId` | `state` | Raw Amount | Rounded Minor Units (`to_minor_units`) | `sheetId` | `postedMoveId` | `missingReceipt` | `onHold` | Rule Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `101` | `Draft` | `10.005` | `1_001` (`10.01`) | `None` | `None` | `true` | `false` | Per-line rounding #1; missing receipt; Draft without move ≠ missing posting |
| `102` | `Draft` | `10.005` | `1_001` (`10.01`) | `None` | `None` | `false` | `false` | Per-line rounding #2 (`10.01 + 10.01 = 20.02` vs sum-then-round `20.01`) |
| `103` | `Submitted` | `45.00` | `4_500` (`45.00`) | `501` | `None` | `false` | `true` | On-hold line remains included in `expenseCount` & `total`; Submitted ≠ missing posting |
| `104` | `Approved` | `80.00` | `8_000` (`80.00`) | `502` | `None` | `true` | `false` | Missing receipt; Approved without move ≠ missing posting |
| `105` | `Posted` | `250.00` | `25_000` (`250.00`) | `503` | `901` | `false` | `false` | Posted with linked posted `account_move` (`postedEvidenceCount += 1`) |
| `106` | `Posted` | `60.00` | `6_000` (`60.00`) | `504` | `None` | `false` | `false` | Posted without linked posted `account_move` (`missingPostingCount += 1`) |
| `107` | `Done` | `120.50` | `12_050` (`120.50`) | `505` | `902` | `false` | `false` | Done with linked posted `account_move` (`postedEvidenceCount += 1`) |
| `108` | `Done` | `35.00` | `3_500` (`35.00`) | `506` | `None` | `false` | `true` | Done without linked posted `account_move` (`missingPostingCount += 1`) + `onHold` |
| `109` | `Done` | `-12.35` | `-1_235` (`-12.35`) | `507` | `903` | `false` | `false` | Net negative credit adjustment with linked posted `account_move` (`postedEvidenceCount += 1`) |
| `110` | `Refused` | `15.00` | `1_500` (`15.00`) | `508` | `None` | `false` | `false` | Refused without move ≠ missing posting; subtotaled separately in `Refused` |

**State subtotals:** `Draft` `2` / `20.02` · `Submitted` `1` / `45.00` · `Approved` `1` / `80.00` · `Posted` `2` / `310.00` · `Done` `3` / `143.15` · `Refused` `1` / `15.00` → **Total `10` lines / `613.17` (`61_317` minor units)**, plus **2 excluded foreign-currency lines** (`excludedOtherCurrencyCount = 2`).

---

## 2. Cross-PR Coordination Notes

### 2.1 Coordination with PR #312 (Reports Workspace & i18n)

- **Owner Reports panel (`frontend/web/app/(modules)/reports/owner-reports-panel.tsx`):**
  - Preserves existing `@lumiere/i18n` `useTranslation()` usage across catalog cards, preview headers, and scope labels.
  - Preserves signed-in report history controls (`useGeneratedOwnerReportHistory`), exact u64 string report ID validation (`exactReportId`), original-byte download (`/api/reports/history/{id}/pdf`), and explicit rerun (`Rerun for the same period` for standard reports; `PrivateExpenseHistoryRow` with `Download saved PDF` and confirmation-gated rerun for `private_expense_review_v1`).
  - Only mounts `<SymbolicExpenseReview />` when `expense_posting_review_v1` is present and previewable in the catalog.
- **Merge / Rebase Guidance with #312:**
  - If PR #312 introduces new i18n namespaces or refactors `owner-reports-panel.tsx` card/history layout, keep the `<SymbolicExpenseReview />` mount point, `refreshHistory={history.refreshPrivate}` callback, and `rendererVersion === "private_expense_review_v1"` branch in history intact.
  - External client consent UI (`symbolic-expense-consent-panel.tsx`) and proposal inbox (`symbolic-expense-inbox.tsx`) are self-contained inside `SymbolicExpenseReview`; follow-up i18n extraction for symbolic copy can migrate strings cleanly without altering `exactReportId`, `ReviewScope`, or `ph-no-capture ph-mask` boundaries.
  - Never persist private report IDs, proposal IDs, digests, nonces, or client IDs in URL search params, React Query caches (`gcTime: 0` on history), `localStorage`, `sessionStorage`, or `history.state`.

### 2.2 Coordination with PR #588 / #592 (Chat & Planner Stack)

- **Strict isolation of the local chat action (`frontend/packages/query-hooks/src/assistant-actions.ts`):**
  - `PRIVATE_EXPENSE_SUMMARY` (`reports.private_expense_summary.navigate`) is intentionally **excluded** from `ALPHA_ASSISTANT_CAPABILITIES` and `ASSISTANT_PAGE_CAPABILITIES`, and `isAssistantModelActionRelevant` unconditionally returns `false` for it.
  - The local resolver (`resolveAssistantActionRequest`) only matches exact parameterless navigation (`"open private monthly expense summary"`). Any period, record ID, free-form prompt, or mutation verb (e.g., `"for 2026-03"`, `"and save it"`, `"generate ..."`) returns `{ kind: "clarify" }` rather than carrying parameters.
  - `assistantActionHref` resolves strictly to the fixed path `"/reports?tab=owner-reports&ownerReportKey=expense_posting_review_v1"` with no user-supplied query parameters.
  - `canPresentAssistantCapability` enforces all five read permissions (`module:reports`, `report`, `hr_expense`, `expense_sheet`, `account_move`) and `dispatchAssistantPresentation` re-checks actor/organization/company scope and every permission after confirmation.
- **Merge / Rebase Guidance with #588 / #592:**
  - Do **not** register `reports.private_expense_summary.navigate` or any symbolic proposal/consent endpoint in the #588/#592 LLM tool/planner registry, RAG UI proposals, or chat execution router.
  - Keep `frontend/web/lib/assistant-native-actions.test.ts` green across rebases—specifically the assertions proving `reports.private_expense_summary.navigate` stays outside model capability catalogs, rejects extra parameters (`prompt`, `recordId`, `reviewMonth`, `href`), and re-checks scope + permissions on dispatch.
  - Reports owns all period selection, consent management, layout review, and report execution; chat remains a parameterless navigation handoff only.
