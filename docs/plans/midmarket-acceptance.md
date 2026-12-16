# Midmarket acceptance · first Wave 6A checks

The [synthetic example](../../scripts/tests/fixtures/midmarket-acceptance.json) defines the
`midmarket-rwf-v1` scenario and normalized capture format. The [validator](../../scripts/validate-midmarket-acceptance.mjs)
compares recorded results with fixed independent controls. It runs offline and never connects to a tenant.

Run the unit and CLI checks from the repository root with Node 22 or newer.

```sh
node --test scripts/tests/midmarket-acceptance.test.mjs
```

For an actual isolated rehearsal, collect the observations below. Check one journey during
development or both together for the same release.

```sh
node scripts/validate-midmarket-acceptance.mjs /tmp/fresh.json
node scripts/validate-midmarket-acceptance.mjs /tmp/fresh.json /tmp/upgrade.json
```

Exit 0 prints a JSON summary for the supplied captures. Exit 1 indicates missing,
unreadable or inconsistent evidence, including the synthetic example. Exit 2 indicates incorrect usage.
The unit tests simulate readbacks. Passing them establishes that the validator detects the tested errors.

## Set up the isolated copies

Use synthetic data only. Repeat the same scenario on a new database and a separate populated
upgrade copy. Use two companies with distinct locations in one organization. Create a third
company in a different organization as the isolation control. Start with one production
component lot at the subject location. Amounts are whole RWF and stock is in component units.

| Scope   | Stock |  Debits | Credits | Receivables | Payables |
| ------- | ----: | ------: | ------: | ----------: | -------: |
| Subject |   100 | 500,000 | 500,000 |     120,000 |   80,000 |
| Sibling |    17 |  81,000 |  81,000 |       9,000 |    7,000 |
| Control |    29 |  41,000 |  41,000 |       6,000 |    2,000 |

Read each opening from the stock and finance records before the first transaction.
Read all balances again at the end. The sibling and control must be unchanged. The subject
must have 40 component units, 501,000 posted debits and credits each and unchanged receivables
and payables. This pre-1B scenario isolates a single journal entry. Version these controls
when the register begins posting stock and financial effects.

Record `source` as `isolated` and set `isolatedTenantAcknowledged` only after verifying the target.
Supply the intended commit and separately observed served commit, deployed module and contract
versions, journey (`fresh` or `upgrade`), unique run ID and database alias. Both journeys
must use the same release and distinct runs and databases. Use decimal strings for record IDs,
including those above JavaScript's safe integer limit. Record the observed organization,
company and run in each section. Store only opaque actor aliases. Omit credentials and personal data.

## Capture results

Save actual values and complete row sets for each operation. Preserve the underlying
readbacks, request traces, CI link, reviewer and limitations with the release evidence.
Keep those artifacts separate from the checked-in example.

1. **Register.** Open a dedicated drawer at 20,000. Sell for 30,000 with 12,000 cash and 18,000 wallet.
   Record the original `pos:<uuid>` key and independently read the saved order and payment IDs after
   dropping the checkout response. Reconnect and retry. Record the retry key, `pos_reference`, all
   session order IDs and payments, totals, change and net cash entries. Count 31,000 and close.
   Read the session's `close_pos_session` audit. Expected cash is 32,000 and variance is −1,000.
   Keep receipt posting disabled for this original scenario so its ledger controls remain reproducible.
2. **Production.** Race two orders for 60 each from the same 100. One reserves and the other
   lacks 20. Retry the winner and read the quant. Cancel it, read again, reserve the other
   order, consume and replay. Final stock is 40 with zero reserved.
3. **Capacity.** Compare remaining and forecast hours for one employee and week. A 40-hour
   calendar with 8 approved leave and 24 committed leaves 8 free. Six hours recorded against
   that allocation leave 8 free. Cancelling leave raises both readings to 16.
4. **Integration.** Request an export without an adapter. Read the resulting intent.
   Expect `unavailable`, `provider_unavailable`, zero attempts, null result and null application time.
5. **Period.** After review, add a 1,000 RWF draft debiting expense and crediting accrued
   liabilities outside trade payables. As an authorized reviewer try both direct and UI close.
   Record the blocking draft from the scoped journal and verify the period stays open each time.
   Post the draft, close, replay and attempt a backdated posting. Count one close event and no backdated posting.
6. **Access.** Use distinct owner, manager, reviewer and operator identities for balances,
   reservation cancellation, close and checkout. Test viewer close and external balance access
   against the same targets. Record actual denials separately from the reviewer's draft blocker.

## Additional checks for integrated registers and deliveries

Use separate fixtures for these checks. Keep the original `midmarket-rwf-v1` balances intact.

| Area | Exercise | Expected evidence |
| --- | --- | --- |
| Drawer | Enable receipt posting. With a 1,000 RWF limit, submit a count 1,001 RWF short with a reason. Try to close directly and to approve as the cashier. | The count awaits independent review, sales pause and neither attempt closes the session. A manager can reject with a note. Recount within the limit and verify a single close. |
| VAT | Post a taxed sale and a partial refund. Run both VAT commands for each period, then rerun after archiving the order. | Tax and taxable sales reconcile to the signed journal lines. The other company and copied references contribute nothing. |
| Leave | Cancel approved single-manager leave in open payroll, then retry. Repeat with a locked payslip and a request requiring two approvals. | One private reason, unchanged approval history and one balance release. Both capacity views refresh. Locked and additional-approval requests remain unchanged. |
| Projects | Save a request, enable an isolated test binding and queue a separate delivery. Drop its response and retry the same key. | The saved request stays unsent. Only one claim can send. Recovery performs a lookup. Missing proof requires review. An unclaimed request expires after 15 minutes. |

Use the [calendar setup](project-calendar-worker.md) and [document gateway contract](../project-export-bridge.md)
with test credentials and synthetic documents. Preserve redacted request IDs and provider readbacks.

## Remaining work

The validator checks consistency of submitted observations. It cannot authenticate their
origin or prove that interruptions and concurrent operations happened. Tenant provisioning,
browser and backend capture automation, upgrade execution, full ledger reconciliation,
refunds, provider sandbox receipts, restore and release sign-off remain separate work.
Extend the existing POS, manufacturing, leave, timesheet and period [browser tests](../../frontend/web/tests/e2e/)
to collect these results alongside server readbacks. Keep the [Rwanda accounting rehearsal](../RWANDA_ACCOUNTING_ALPHA_REHEARSAL.md)
as a separate finance gate.
