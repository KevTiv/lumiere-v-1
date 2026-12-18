# From a Sales request to reconciled invoices

Choose the selling company and use an explicit order command in the Assistant. Replace the sample values with your own.

```text
@create sales order for customer ID 24, pricelist ID 3, currency ID 1,
warehouse ID 5. Add 10 of product ID 47 in sales unit ID 6.
Use the pricelist price and client_order_ref QUOTE-204.
```

Customer and product names can be written in double quotes, for example `customer "Acme Corporation"` and `product "Wireless Ergonomic Mouse"`. The Assistant checks access and requires one matching record. Use an ID for ambiguous names. Include the quantity and unit on every product line. Chat accepts up to twelve lines per order. Use `client_order_ref` for the customer’s reference and double quotes if it contains spaces. A reference number, an unrelated number in a note or an open page cannot supply a missing record ID.

Sales calculates prices from the selected pricelist and takes sales taxes from each product. Use the Sales workspace for special commercial terms. The gateway and database reject price, discount and tax overrides. A plain request to open a sales order still navigates to Sales. The **Red Action Drafts** form also accepts a single line without a model call.

## Approve the quotation

1. Review the customer, items, units, prices and total on the saved proposal. Reject incorrect proposals and request a replacement.
2. A different authorized user opens **Approvals** at `/approvals?view=ai-drafts` in the same company. They approve or reject the draft. A change to a reviewed customer, product or price can invalidate the saved terms.
3. Return to the conversation. The card checks the saved outcome on reopening and while visible. **Open created record** goes to the exact quotation at `/sales/orders/<id>`. Approval creates a Sales order in **Draft**.

The default review period is 24 hours. Reviewers receive an in-app reminder after 18 hours if the proposal is still pending. The database schedules expiry and addresses the result to the proposer. The inbox can also run expiry. A rejected or expired proposal cannot execute.

## Continue the order

Choose **Continue Sales workflow** on the approved card. Each action requires a separate review and explicit confirmation. The Assistant checks the current order, its lines and each linked document again before submitting. Only perform actions that you would authorize in the corresponding ERP module.

| Step | What to verify |
| --- | --- |
| Confirm order | Check the quotation and customer authorization. If Sales requires another approval, wait for that decision and refresh. |
| Confirm transfer and reserve stock | Review the linked outgoing delivery. Resolve stock shortages in Inventory before reserving. |
| Validate delivery | Enter the quantity delivered for each item. A short shipment creates a backorder for the remaining units. Each listed quantity must be positive. |
| Create invoice | Choose quantities per eligible line or a percentage of the remaining eligible quantities. Enter the sales journal, income account and receivable account IDs. |
| Post invoice | Check the draft invoice and enter the cost of goods sold and inventory account IDs. |
| Record customer payment | Enter the amount actually received up to the outstanding balance, date, journal and a unique receipt reference. This records a payment in the ERP. It does not collect money from a customer. |
| Post payment | Review the payment and complete any required finance approval. |
| Reconcile payment | Check the invoice IDs in allocation order and apply the posted payment. If a balance remains, wait for the next receipt. The final status requires all units invoiced and every invoice paid in full. |

If order confirmation or payment posting opens another approval, the card pauses. Choose **Open approval** when the task is visible in your inbox. After a decision, choose **Refresh workflow** to check the ERP records again.

## Split a shipment and collect instalments

For ten units at 10 each with no tax, deliver six and check that the backorder contains four. Create and post the first invoice for 60. Record, post and reconcile a receipt for 25. Verify the balance of 35 before recording the second receipt. Once that invoice is settled, confirm and reserve the backorder, deliver four and invoice 40. Reconcile the third receipt for 40. The card keeps links to both deliveries, both invoices and all three receipts.

New stock-only quotations use delivery-based invoicing. Service and mixed orders use order-based invoicing after the stock deliveries are complete. Existing approved quotations retain their original terms. A pending proposal whose reviewed terms changed needs a new review.

The card checks the transfer revision and the full set of moves, including each revision, demand and previously recorded quantity. The database saves the quantities, validates stock and creates the backorder in one transaction. If a second operator saved a different quantity, refresh and check the new delivery before continuing. Use Inventory for a line with zero delivered units, a correction to saved quantities or a branching delivery chain.

## Take a deposit and split billing

1. After confirmation and before the first invoice, choose **Record deposit**. Enter the actual amount received, date, journal and a unique reference. Post the payment. The deposit stays on account until posted invoices cover it.
2. Deliver ten units priced at 10 each. For an untaxed order with a deposit of 10, enter **30%** on the first invoice, or choose three units. Post the invoice for 30 and apply the deposit. Its balance is now 20.
3. Choose **Create invoice** again while the first balance remains open. Post the remaining seven units for 70. When another delivery is due, the card also lets you work on the backorder before collecting payment.
4. Record a payment of 80, post it and review the allocation. Reconcile 20 against the first invoice and 60 against the second. The last invoice still has 10 due. The card applies each payment once, starting with the oldest outstanding invoice on this order.

Enter a percentage from 0.01 to 100 with up to two decimal places. It applies to each remaining billable quantity. For example, 50% after a 30% invoice bills 35% of the original unsplit quantity if nothing else changed. The ERP checks the invoice against the currency precision. Use individual quantities when a percentage would leave an amount between currency units. Individual lines can have zero quantity. The invoice must have a positive total. Each payment must fit the current balance. The card supports up to 64 receipts per invoice for individual collections and 64 in the order sequence for deposits, combined payments and bank settlements. Keep using the order sequence after starting it.

## Collect one payment across orders

1. Choose **Combine orders** on a sale with an open invoice. Enter the other order IDs separated by commas. Include the current order only once by leaving it out of that field.
2. Choose **Check balances**. Verify the customer, every invoice, each balance and the total. The card accepts two to twelve distinct confirmed sales in one organization and company with the same customer, invoice customer and currency.
3. Each order defaults to its full balance. Enter a smaller positive amount for any order that is only partly paid. For example, on orders with balances of 80 and 60, enter 50 and 40 for a receipt of 90. Verify that the total matches the money received. Remove an order from the selection if nothing was paid toward it.
4. Supply a unique reference, journal and date. Post the payment, complete any approval, then reconcile it. Check the same payment ID, the amount applied to each invoice and the remaining 30 and 20 on the two orders. The system pays the oldest open invoices first within each order. A changed balance requires another review.

## Match a statement and issue a credit

For the remaining 10, choose **Reconcile bank statement line** and enter the imported line ID. Use a matching inbound statement line for this company and invoice customer, in the supported base currency, covering the full open balance. This action records the payment. Do not separately record the same money. If approval is required, refresh after the decision and finish matching the same line. Check that the line is reconciled, the payment is linked and the invoice balance is zero.

After settlement, choose **Request return**, select a delivered item, specify the quantity and enter a reason. Confirm the return and the incoming transfer, reserve it and confirm physical receipt. Then create and post the linked credit note. The card checks the quantity, customer, currency and credit amount. Repeat for another line or a later return of the same item. Each request covers one line. The card tracks up to 64 returns, subtracts prior returns and verifies each linked credit before continuing.

For a cash or bank refund, choose **Record customer refund** and select the outstanding credit. Enter the amount actually refunded, up to the open credit, the cash or bank journal, payment date and a unique refund reference. Choose **Post refund**, complete any required approval and choose **Apply refund to credit**. Check the outbound customer payment, its link to the posted credit and the remaining credit. For a credit of 50 refunded in two payments of 20 and 30, verify 30 outstanding after the first payment. Repeat with a new reference and verify zero outstanding. Up to 64 payments can be recorded per return. The last must clear the balance. The ERP records the refund in the ledger. The operator handles the actual cash or bank transfer separately.

### Create a replacement quotation

For an exchange, choose **Create replacement draft** after receiving the goods and before creating the credit. Confirm the original product, unit of measure, returned quantity, price, currency and tax-inclusive total. This path supports a single returned line at the original undiscounted price. A return created through this review can have one replacement across chat and Sales. Ordinary Sales returns still support multiple exchanges. A retry of the same request retrieves the existing quotation.

Follow **Replacement** to review and confirm the draft in Sales. If a replacement was already created outside chat, check the native record. Review any credit and refund against the original order separately. The replacement needs its own stock, delivery and payment review. Use Sales for substitute products or negotiated price differences.

### Correct payment allocations

Open the payment in Finance and verify its journal entry and all affected invoices before cancelling. Cancellation reverses the selected payment across all its invoices. When two receipts share one invoice, the database restores only the cancelled receipt’s applied amount. For example, cancelling a receipt applied as 50 and 40 restores those amounts to their respective invoices. Payments from other receipts keep their own allocations.

After correction, compare the outstanding amounts, the order totals and the reversal entry. Use the bank settlement workflow for a bank-owned payment. An ambiguous legacy allocation or a changed ledger stops the correction. Refer it to Finance. Bank differences, unlinked external payments and corrections to only one part of a combined receipt still require separate review.

## Recover a lost response

- Chat uses a stable turn UUID scoped to the requester, organization and company. Transport retries use that UUID. Resending the same unresolved text in the same browser tab reuses the saved UUID. An explicit history retry only looks for an existing effect. After a successful response, a new command starts another proposal.
- Use **Check outcome** for an approval and **Refresh workflow** for subsequent operations. Reopening the card rebuilds progress from authorized ERP records. No stock or accounting command runs on refresh. Each invoice is tied to the exact order, previous invoices and quantities reviewed. Receipts are numbered within the originating invoice or order. After a lost response check those links before recording another payment.
- If a delivery response is lost, check the completed moves and the backorder. A replay of the same request cannot ship the goods twice.
- A failed native approval transaction rolls back its writes. Resolve the cause and review the pending draft again or reject it. A timeout alone does not authorize another financial write.

## Review actions in other modules

Type `/review warehouse` in a fresh chat message to search the actions available to you. Type `/review Start warehouse task #21` or `Start warehouse task #21` to select an exact action and record. Search alone leaves the record blank. Use a standalone message with the managed assistant. Reopening history never confirms a step.

You can also open **Review an ERP action** in the assistant and search by module or action. Choose an available action and a record ID. Check the organization, company, record and current state. Confirm one change at a time. The card reads the record again before submitting and verifies the expected field afterward. A stale record, missing field, inaccessible row or unverified outcome stops the step. Check pending approvals before resubmitting.

After a verified change, the card offers available follow-up actions on the same record. Review each one again. Changing an input clears the authorization checkbox. A command that requires approval can stay pending. Refresh before attempting any repeat.

### Workflow handoffs

Review the warehouse assignment and transfer before confirming. Starting a shared task assigns it to you. The database checks the operator, company, assignment, transfer and previous state in the same transaction. A reassignment or competing start invalidates the review. Refresh to see the owner. Start a pending task before marking it done.

Use **Claim workflow task** to claim eligible finance work for yourself. Chat checks the current assignment, task revision, workflow instance revision, company and linked business record. Each decision requires its own permission (`workflow_task:approve`, `workflow_task:reject` or `workflow_task:complete`). Use **Open approval** for delegated work or a decision that requires a comment. A reassignment, disconnect or change in permissions requires a new review.

After a lost response, return to the same conversation in the original browser tab and review the same task and action. Chat checks the saved command receipt without sending a second command. If the receipt remains unavailable, check the task in Approvals before taking further action. Another actor or conversation cannot claim that receipt.

### Review saved product imports

For a saved product batch, load the company currency and review the mapping and source rows. Resolve duplicates and skip products already present. A changed source, mapping or catalog match requires a fresh review. For one batch of up to 1,000 products, a failed-row retry prepares another review containing only confirmed failures. The original task keeps its receipt. Check the original job before confirming rollback. Product rollback deactivates eligible products created by that job. Verify the resulting job status before retrying.

### What chat can verify

Inventory exception reviews check the issue and the linked stock record. The native audit records who resolved the issue. Consignment reviews check the vendor, product, warehouse and record timestamps. Timesheet reviews reject billed entries and running timers. The records do not supply a separate agreement validity range or timesheet period lock. The service still applies its own business rules.

| Workspace | Reviewed paths |
| --- | --- |
| Sales, CRM and Helpdesk | Confirm and lock or unlock a sales order, qualify and convert a lead to a customer, mark an opportunity won or lost and reopen it, complete an activity, assign, reprioritize, close or reopen a ticket |
| Purchasing | Send a quotation, confirm, cancel, lock or unlock a purchase order |
| Inventory, Warehouse and Products | Resolve exceptions, start and complete or cancel batches and warehouse tasks, rename a product or change its availability for sales or purchases |
| Manufacturing and Production | Confirm, start, record remaining production and finish an order, cancel eligible orders, start or pass visual checks, start and finish work orders |
| Accounting, Expenses and Reports | Open, close or reopen a fiscal period, post a journal entry, vendor bill, vendor credit, vendor payment or balanced bank statement, confirm and close a fixed asset, attach an expense, submit and approve or refuse a sheet, post and reimburse it, generate, export and archive reports |
| HR and Projects | Submit, reset, approve, refuse or cancel leave. Archive and reactivate projects, enable or disable time entry and timers, schedule a task deadline, request changes, resume, approve, complete or cancel tasks, validate, reject or reopen timesheets |
| Subscriptions and Distributor | Activate, pause, resume or close a billed subscription, activate consignment and receive vendor-owned stock at the warehouse stock location |
| POS | Activate and deactivate a register, submit a drawer count, approve or reject a pending close as a separate reviewer |
| Fleet and IoT | Rename vehicles, assign or remove drivers, record device status changes and resolve alerts |
| Proposals | Send for review, return for edits, submit, approve for award, award, reject or archive |
| Documents and Calendar | Lock a document for five minutes, edit its name or description and release your own lock, change a public event location, confirm or cancel the event |
| Approvals, My work and Workflows | Claim eligible finance tasks, then approve, reject or complete them when allowed |
| Settings and Forms | Relabel, enable or disable a field with a revision check, update the active company’s city |
| Overview | Mark a notification addressed to the signed-in user as read |

The menu contains 124 reviewed choices across 22 ERP coverage groups. They use 84 distinct native commands. Availability depends on module visibility, record permissions and native approval rules. Organization-wide edits apply across companies. Posting a journal entry or vendor bill requires matching balanced lines before and after the change. A vendor payment requires a linked, balanced journal entry in the same company. Expense posting requires a linked posted journal entry. Reimbursement requires a second posted entry. Consignment receipts check the vendor, product, location and quantity change. Recording device status does not control hardware. Use the native workspaces for operations outside this menu, including initial setup, payroll, imports and complex adjustments.

## Setup and verification

Configure the default agent for action drafts and live reads, the runtime writer, spend reader, generation provider and budget. Sync the built-in skills and authorize the requester for `action_draft_generation` and `create_sale_order_draft`. Enable `create_sale_order` for the organization in the AI reducer allowlist with resource `sale_order` and action `create`. The development seed includes this entry. Existing and production organizations require explicit configuration.

Chat uses the same permissions for typed requests, action cards, record questions and the review menu. Chat and the approvals inbox also share draft controls. A change to the signed-in operator, company or permissions clears pending confirmations. Review the current record again before continuing. Each service still checks access to the record and enforces its approval rules when processing the command.

Both users need active company membership, draft read access and Sales create permission. The proposer needs access to the Sales module for both chat and direct order draft requests. The proposer needs `ai_action_draft:create` and `ai_agent_run:write`. The reviewer needs `ai_action_draft:write`. Continuing requires read access to each linked record and the native permission for each command, including `sale_order:confirm`, `stock_picking:write`, `stock_move:write`, `stock_picking:create` and `stock_move:create` for short shipments, `account_move:create`, `account_move:write`, and `payment:create`, `payment:post` and `payment:reconcile`.

The #141 terminal guards and #579 checked approval binding protect the generation run. Saving the proposal and entering the wait share a transaction. The review reducer verifies the immutable request, current authority and Sales terms. It creates the native order and writes the run receipt in one transaction. That run ends with the quotation. Later steps use the normal module commands, permissions, approval gates and linked records. Contracts `v0.3.198` include `execute_reviewed_sale_step` and the internal scheduled job `fire_ai_draft_review`. Check the release manifest, apply the durable projection through catalog version 68 and deploy the matching database module, API, gateway and web changes together. Publishing the contracts alone leaves running services unchanged.

- Run `pnpm test:reviewed-execution` from `frontend/web` to check the action builders, stale reviews, readback and payment allocation. The browser fixture in `frontend/web/tests/accounting-workflow-ui.spec.ts` covers lost responses, split delivery, percentage billing, partial cross-order settlement, repeat returns and partial refunds with simulated ERP records. It also checks a warehouse task from review to completion after a stale read and lost responses.
- In an isolated development module built with `LUMIERE_ENABLE_DEV_REDUCERS=1`, run `run_all_ai_tests`, `run_all_sales_tests` and `run_accounting_payment_multi_invoice_residual_test`. The Sales fixture checks changed move membership, duplicate sale lines, competing quantities and replay against the database.
- The authenticated chat scenario in `frontend/web/tests/e2e/ai-harness-policy.spec.ts` races two warehouse operators with quantities of five and six on the same transfer. It checks a single winning quantity, the exact conflicting delivery error for the competing submission, a successful replay of the winner by the other operator and a single backorder. Use a disposable seeded web, API, database and gateway stack with fixture account provisioning, a working provider, available stock and an open accounting period. Set `E2E_REQUIRE_AI=1` to fail when the gateway is unavailable.

### Rehearse with disposable users

For a repeatable local run, use a development database with test reducers and the matching API, gateway, web and PostgreSQL migrations. Give the gateway its own test identities and budget. Bind the gateway with `LUMIERE_AI_GATEWAY_BIND_IP=127.0.0.1`. Set `OLLAMA_URL=http://127.0.0.1:3975`, `EMBEDDING_PROVIDER=disabled` and `VISION_PROVIDER=disabled` and leave `KONG_LLM_URL` unset. Keep the fixture port free.

After `pnpm e2e-seed-fixture`, set `STDB_HOST` to the disposable loopback HTTP address and supply the matching `STDB_MODULE` and `STDB_SERVER_TOKEN` in your test environment. The local price and budget seed checks for the demo organization and its default Ollama agent. It refuses to overwrite an existing allowance. From `frontend/web`, run the following with the web app listening on port 3974.

```sh
export E2E_SALES_OLLAMA_PORT=3975 OLLAMA_URL=http://127.0.0.1:3975
LUMIERE_E2E=1 node scripts/e2e-seed-sales-ollama.mjs
E2E_REQUIRE_AI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3974 \
  pnpm exec playwright test tests/e2e/ai-harness-policy.spec.ts --grep P4-AI-02 --workers=1
```

The authenticated cases use a reviewer who can approve an order but cannot propose one. The chat case uses a dedicated test price of 10, splits a delivery between competing operators, partially settles a second invoice, and matches its last 10 against a bank statement. It also checks two returns, recovery of the original replacement draft after a lost response and two partial refunds. The combined receipt case applies 50 and 40 against balances of 80 and 60, loses the response and checks the original payment and remaining balances of 30 and 20.

To test an independent vendor bill correction, run `tests/e2e/cov05-reviewed-purchase.spec.ts` with one Playwright worker on the same disposable stack. The buyer orders eight units, receives three and retries the receipt. An independent reviewer corrects the draft bill before posting. The test checks the three billed units, the outstanding five, the vendor payment and the remaining payable.

For a separate draft-only check, set `E2E_SALES_QUALIFICATION=fixture` and run `tests/e2e/sales-provider-qualification.spec.ts`. This checks clarification, refusal, replay and unchanged Sales order IDs. See the [provider test setup](../../frontend/web/tests/e2e/README.md) for the optional local model configuration.

The local fixture answers only the expected quotation request and checks that retries use one completion. It replaces the language model. Authentication, approval, stock and accounting use the local services. Omit `E2E_SALES_OLLAMA_PORT` to exercise a configured provider. The test creates records, so use a disposable environment.
