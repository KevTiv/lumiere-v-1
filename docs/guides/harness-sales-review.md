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
| Create invoice | Choose how many units of each eligible line to bill. Enter the sales journal, income account and receivable account IDs. |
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
2. Deliver ten units priced at 10 each. For an untaxed order with a deposit of 10, enter three units on the first invoice. Post the invoice for 30 and apply the deposit. Its balance is now 20.
3. Choose **Create invoice** again while the first balance remains open. Post the remaining seven units for 70. When another delivery is due, the card also lets you work on the backorder before collecting payment.
4. Record a payment of 80, post it and review the allocation. Reconcile 20 against the first invoice and 60 against the second. The last invoice still has 10 due. The card applies each payment once, starting with the oldest outstanding invoice on this order.

Invoice quantities can be zero on individual lines. The invoice must have a positive total. Each payment must fit the current balance. The card supports up to 64 receipts per invoice for individual collections and 64 in the order sequence for deposits, combined payments and bank settlements. Keep using the order sequence after starting it.

## Match a statement and issue a credit

For the remaining 10, choose **Reconcile bank statement line** and enter the imported line ID. Use a matching inbound statement line for this company and invoice customer, in the supported base currency, covering the full open balance. This action records the payment. Do not separately record the same money. If approval is required, refresh after the decision and finish matching the same line. Check that the line is reconciled, the payment is linked and the invoice balance is zero.

After settlement, choose **Request return**, select a delivered item, specify the quantity and enter a reason. Confirm the return and the incoming transfer, reserve it and confirm physical receipt. Then create and post the linked credit note. The card checks the quantity, customer, currency and credit amount. It supports a single return of one order line. Use the native workspaces for further returns, cash refunds, reversals, unlinked external payments and bank differences.

## Recover a lost response

- Chat uses a stable turn UUID scoped to the requester, organization and company. Transport retries use that UUID. Resending the same unresolved text in the same browser tab reuses the saved UUID. An explicit history retry only looks for an existing effect. After a successful response, a new command starts another proposal.
- Use **Check outcome** for an approval and **Refresh workflow** for subsequent operations. Reopening the card rebuilds progress from authorized ERP records. No stock or accounting command runs on refresh. Each invoice is tied to the exact order, previous invoices and quantities reviewed. Receipts are numbered within the originating invoice or order. After a lost response check those links before recording another payment.
- If a delivery response is lost, check the completed moves and the backorder. A replay of the same request cannot ship the goods twice.
- A failed native approval transaction rolls back its writes. Resolve the cause and review the pending draft again or reject it. A timeout alone does not authorize another financial write.

## Review actions in other modules

Open **Review an ERP action** in the assistant. Choose an available action and a record ID. Check the organization, company, record and current state. Confirm one change at a time. The card reads the record again before submitting and verifies the expected field afterward. A stale record, missing field, inaccessible row or unverified outcome stops the step. Check pending approvals before resubmitting.

| Workspace | Actions currently available for review |
| --- | --- |
| Sales, CRM and Purchasing | Confirm a sales or purchase order, complete an activity or reopen a Helpdesk ticket |
| Inventory, Warehouse and Products | Resolve an inventory exception or IoT alert, start a picking batch or rename a product |
| Manufacturing and Production | Confirm a manufacturing order, start a quality check or start a ready work order |
| Accounting, Expenses and Reports | Confirm a fixed asset, submit an expense sheet or generate a financial report |
| HR and Projects | Submit a leave request or reactivate a project |
| Subscriptions, POS and Distributor | Activate a subscription, register or consignment agreement |
| Fleet and Proposals | Rename a vehicle or approve a submitted proposal for award |
| Documents and Calendar | Lock a document for five minutes or change a public event location |
| Approvals, My work and Workflows | Claim an eligible workflow task |
| Settings and Forms | Change a form field label with a revision check or update the active company’s city |
| Overview | Mark a notification addressed to the signed-in user as read |

These are selected actions. The broader ERP command catalog still requires each module’s own workflow. Access follows workspace visibility, record permissions and the native command’s approval rules. Organization-wide edits apply across companies.

## Setup and verification

Configure the default agent for action drafts and live reads, the runtime writer, spend reader, generation provider and budget. Sync the built-in skills and authorize the requester for `action_draft_generation` and `create_sale_order_draft`. Enable `create_sale_order` for the organization in the AI reducer allowlist with resource `sale_order` and action `create`. The development seed includes this entry. Existing and production organizations require explicit configuration.

Both users need active company membership, draft read access and Sales create permission. The proposer needs `ai_action_draft:create` and `ai_agent_run:write`. The reviewer needs `ai_action_draft:write`. Continuing requires read access to each linked record and the native permission for each command, including `sale_order:confirm`, `stock_picking:write`, `stock_move:write` for short shipments, `account_move:create`, `account_move:write`, and `payment:create`, `payment:post` and `payment:reconcile`.

The #141 terminal guards and #579 checked approval binding protect the generation run. Saving the proposal and entering the wait share a transaction. The review reducer verifies the immutable request, current authority and Sales terms. It creates the native order and writes the run receipt in one transaction. That run ends with the quotation. Later steps use the normal module commands, permissions, approval gates and linked records. Regenerate and publish the contracts for `execute_reviewed_sale_step` and the internal scheduled job `fire_ai_draft_review`, update the deployment pin and deploy the database module, API, gateway and web changes together.

- Run `pnpm test:reviewed-execution` from `frontend/web` to check the action builders, stale reviews, readback and payment allocation. The browser fixture in `frontend/web/tests/accounting-workflow-ui.spec.ts` covers lost responses, split delivery, combined settlement and the return-to-credit flow with simulated ERP records.
- In an isolated development module built with `LUMIERE_ENABLE_DEV_REDUCERS=1`, run `run_all_ai_tests`, `run_all_sales_tests` and `run_accounting_payment_multi_invoice_residual_test`. The Sales fixture checks changed move membership, duplicate sale lines, competing quantities and replay against the database.
- The authenticated chat scenario in `frontend/web/tests/e2e/ai-harness-policy.spec.ts` races two warehouse operators with quantities of five and six on the same transfer. It checks a single winning quantity, an idempotent replay by the losing operator and a single backorder. Use a disposable seeded web, API, database and gateway stack with fixture account provisioning, a working provider, available stock and an open accounting period. Set `E2E_REQUIRE_AI=1` to fail when the gateway is unavailable.
