# FIN-05 Finance Pilot Rehearsal Runbook

This runbook governs the mandatory 6-step Finance Pilot rehearsal executed against an isolated rehearsal environment before promoting Finance Pilot module groups (`COV-03`, `COV-04`, `COV-05`, `COV-08`, `COV-11`, `COV-12`, `COV-20`).

> **Scope Boundary — Open Exclusions (Out of Scope):**
> Passing the Finance Pilot rehearsal **never** authorizes or certifies:
> - Regulatory compliance packs
> - Rwanda RRA / VSDC statutory invoicing
> - Statutory tax or payroll filings (including STP)
> - IoT (`COV-16`) hardware telemetry or device control
>
> All four exclusions remain strictly out of scope and are visibly recorded in every generated sign-off and release-review artifact.

## 1. Prerequisites & Isolation Setup

Before running Step 1, provision and verify the following isolated setup:

1. **Isolated companies:**
   - **Company A (`co-finance-pilot-a`):** Primary rehearsal company with clean chart of accounts, open fiscal period `2026-12`, and zero prior transactions.
   - **Company B (`co-finance-pilot-b`):** Separate isolated company seeded with a private reference record (`INV-COMP-B-0001`) to verify strict cross-tenant isolation.
2. **Distinct operator personas (segregation of duties):**
   - **Tenant Admin (`op-admin`):** Invites staff and configures roles/company access.
   - **Bookkeeper (`op-bookkeeper`):** Primary executor for imports, orders, invoices, expenses, and bank allocations. Must **not** hold independent approval authority.
   - **Independent Approver (`op-approver`):** Strictly distinct identity from `op-bookkeeper`; approves purchases, expenses, and period close, and provides the second sign-off.
   - **Read-Only User (`op-readonly`):** Scoped to Company A read-only permissions; must have zero write access in Company A and zero read/write access in Company B.
3. **Lock pre-execution expectations:**
   Record the exact expected balances, control totals, and invariant outcomes **before** executing Step 1. The rehearsal harness computes and locks `pre_execution_expectations_sha256` before any mutation runs.

### Pre-Execution Expected Ending Control Totals

| Account / Control Area | Expected Ending Balance | Notes |
| --- | ---: | --- |
| `1000_cash` (Cash / Bank) | `1658.00` | Unchanged by FIN-02 selective allocation unwind |
| `1100_ar` (Accounts Receivable) | `60.00` | `20.00` (`INV-001`) + `40.00` reopened (`INV-S5-B`) |
| `1200_inventory` (Inventory) | `500.00` | Exactly `50` units @ `10.00` |
| `1300_input_vat` (Input VAT) | `9.00` | `18.00` purchase bill VAT − `9.00` FIN-03 return credit |
| `2000_ap` (Accounts Payable) | `59.00` | `118.00` vendor bill − `59.00` FIN-03 return credit |
| `2100_output_vat` (Output VAT) | `18.00` | `21.60` invoice VAT − `3.60` return credit VAT |
| `2200_employee_payable` | `0.00` | Expense `40.00` posted and fully reimbursed |
| `2300_customer_unapplied_cash` | `50.00` | `10.00` (FIN-01 overpayment) + `40.00` (FIN-02 unwind) |
| `3000_opening_equity` | `1700.00` | Opening import + non-duplicating row correction |
| `4000_sales_revenue` | `390.00` | Step 2 net `100.00` + Step 5 net `290.00` |
| `4100_subscription_revenue` | `100.00` | Step 4 recurring billing run |
| `5000_cogs` | `50.00` | `60.00` delivered − `10.00` returned |
| `5100_operating_expenses` | `40.00` | Step 4 approved expense |
| **Trial Balance Debits == Credits** | **`2317.00 == 2317.00`** | **Required variance: `0.00`** |

## 2. The 6-Step Finance Rehearsal Sequence

### Step 1 — Staff Invite, Access Configuration, Opening Import & Duplicate Replay
1. Invite `op-bookkeeper`, `op-approver`, and `op-readonly` into Company A; verify distinct bookkeeper/approver identities.
2. Import the opening balance file containing 2 valid rows (Cash `1000.00`, Inventory `500.00` / 50 units) and 1 malformed row (mixed debit and credit).
3. Verify the malformed row is rejected with zero partial ledger effect.
4. Replay the exact same opening file (identical SHA-256) and verify HTTP `409`/idempotent refusal with zero duplicate rows.
5. Submit a corrected file (new SHA-256) for only the rejected row (Cash `200.00`) and verify non-duplicating commit (`1700.00 == 1700.00`).

### Step 2 — Lead to Quote, Partial Delivery, Invoice, Installment, Return Credit & Dropped-Response Lookup
1. Convert CRM lead -> opportunity -> quotation -> confirmed sales order `SO-001` (10 units @ `20.00` + 18% VAT).
2. Execute partial delivery `DEL-001` for 6 of 10 units (4 backordered; COGS `60.00`, Inventory `-60.00`).
3. Post customer invoice `INV-001` for the 6 delivered units (`120.00` net + `21.60` VAT = `141.60`).
4. Collect installment `PAY-001` (`80.00`; residual `61.60`).
5. Process 1-unit customer return `RET-001` and credit note `CN-001` (`20.00` net + `3.60` VAT = `23.60`; residual `38.00`, Inventory `+10.00`).
6. Submit installment `PAY-002` (`18.00`, reference `REF-STEP2-DROP-001`), simulate a dropped HTTP response after commit, recover the committed payment by canonical reference lookup without re-dispatching, and verify replay idempotency (`INV-001` residual `20.00`, zero duplicates).

### Step 3 — Purchase Approval, Partial Receipt, Bill Match & FIN-03 Proportional Supplier Return Credit
1. Bookkeeper submits purchase order `PO-001` (20 units @ `10.00` + 18% VAT). Verify bookkeeper self-approval is refused; `op-approver` approves independently.
2. Receive partial shipment `RCPT-001` (10 units).
3. Match vendor bill `BILL-001` to the 10 received units: **`100.00` net + `18.00` tax = `118.00` total**.
4. Return 5 of the 10 received units (`SRET-001`) and issue supplier return credit `VCN-001`: verify **FIN-03 proportional credit `100 + 18 -> 50 + 9` (`59.00` total)**.
5. Verify stock (`50` units / `500.00`), AP residual (`59.00`), Input VAT (`9.00`), and balanced journals.

### Step 4 — Expense Post & Reimburse, Recurring Subscription Billing & FIN-04 Reload/Link Verification
1. Bookkeeper submits expense `EXP-001` (`40.00`) with receipt hash; `op-approver` approves; post expense (`JE-EXP-POST`) and reimburse employee (`JE-EXP-REIMB`, Employee Payable `0.00`).
2. Run recurring subscription `SUB-001` (`RUN-001`), post invoice `INV-SUB-001` (`100.00`), and collect payment `PAY-SUB-001` (`100.00`, residual `0.00`).
3. Perform **FIN-04 reload & link verification**: reload canonical state and verify every bidirectional link (`EXP-001` -> source & reimbursement moves; `SUB-001` -> `RUN-001` -> `INV-SUB-001` -> `PAY-SUB-001`).

### Step 5 — Bank Settlement Exceptions & Selective Allocation Unwind (FIN-01 & FIN-02)
1. **FIN-01 Split settlement (`60 + 40 / 100`):** Settle `INV-S5-1` (`100.00`) with `PAY-S5-1A` (`60.00`) and `PAY-S5-1B` (`40.00`); verify residual `0.00`.
2. **FIN-01 Overpayment (`110 / 100` leaving `10` unapplied):** Apply `PAY-S5-2` (`110.00`) against `INV-S5-2` (`100.00`); verify invoice residual `0.00` and **`10.00` explicitly held in `2300_customer_unapplied_cash`**.
3. **FIN-02 Selective allocation unwind (`90 -> 50 A + 40 B`, release B only):** Allocate `PAY-S5-3` (`90.00`) across `INV-S5-A` (`50.00`) and `INV-S5-B` (`40.00`). Record cash balance before unwind (`1658.00`). Release only `INV-S5-B`'s allocation (`40.00`) and verify:
   - `INV-S5-A` remains settled (`0.00` residual)
   - `INV-S5-B` reopens (`40.00` residual)
   - `PAY-S5-3` shows `50.00` applied / `40.00` unapplied
   - **Cash balance remains strictly unchanged (`1658.00 == 1658.00`)**

### Step 6 — Reconciliation, Export, Period Close, Backdated Refusal, Reconnect & Isolation
1. Reconcile Trial Balance (`2317.00 == 2317.00`, variance `0.00`) and every subledger (AR `60.00`, AP `59.00`, Inventory `500.00`, Unapplied Cash `50.00`) against GL control accounts.
2. Export Trial Balance, AR Aging, and AP Aging with SHA-256 provenance digests bound to Company A.
3. Close period `2026-12` as `op-approver`.
4. Attempt a backdated posting in `2026-12` and verify HTTP `422 period_closed` with zero ledger mutation.
5. Disconnect, reconnect, and verify canonical snapshot SHA-256 matches pre-disconnect state (`lost_accepted_records == 0`).
6. Verify `op-readonly` receives HTTP `403` when attempting to post in Company A and HTTP `403` with `0` rows when attempting to view Company B.

## 3. Running the Executable Harness

```bash
python3 scripts/rehearse-finance-pilot.py \
  --candidate-sha "<40-char-git-sha>" \
  --operator-a-id "op-bookkeeper" \
  --operator-a-name "Primary Bookkeeper" \
  --operator-b-id "op-approver" \
  --operator-b-name "Independent Finance Approver" \
  --output-json /tmp/fin05-signoff.json \
  --output-md /tmp/fin05-signoff.md
```

Exit code `0` confirms all 6 steps passed, all 5 stop-expansion checks remained untriggered, and dual-operator sign-off succeeded. Exit code `1` halts fail-closed.

## 4. Stop-Expansion Criteria (Fail-Closed Halt Protocol)

Immediately halt pilot expansion if **any** of the following triggers occur:

| Trigger | Condition | Action |
| --- | --- | --- |
| `unexplained_difference` | Any non-zero Trial Balance, subledger-to-GL, or expected-vs-actual variance | Halt immediately; file P0 finance defect; do not promote |
| `duplicate_financial_or_inventory_effect` | Any duplicate journal entry, payment, invoice, credit note, import row, or stock move | Halt immediately; investigate idempotency boundary |
| `unauthorized_cross_company_disclosure` | Any Company B row returned to Company A or read-only persona | Halt immediately; escalate as P0 tenant-isolation incident |
| `lost_accepted_record` | Any committed record missing or altered after dropped-response lookup or reconnect | Halt immediately; investigate durability / projection lag |
| `undisclosed_manual_db_repair` | Any direct DB hotfix or undisclosed manual SQL repair used during rehearsal | Halt immediately; invalidate run and re-rehearse cleanly |

## 5. Dual-Operator Sign-Off

Both **Operator A** (Bookkeeper / Executor) and **Operator B** (Independent Approver / Verifier) must sign off using distinct identities. Single-operator or self-signoff is automatically rejected by `scripts/rehearse-finance-pilot.py` and `scripts/build-release-review.py`.
