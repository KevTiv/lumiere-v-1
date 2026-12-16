# Production & Jobs

Production & Jobs is a company workspace for a run of work. One job uses one saved template version. A job may deliver a service without producing a stock item. Farm events, inventory, manufacturing, sales, projects, HR and accounting keep their own records and permissions.

## Implementation and verification plan

1. Expand the existing versioned batch schema. Keep the existing routes, record IDs, import references, role assignments and poultry history. Scope every lookup and change to the authorized organization and company.
2. Offer starting templates for crop farming, poultry, manufacturing and services. Let the company configure the sequence, responsible team, measured outputs, custom fields, independent sign-off and required ERP evidence. Protect jobs already in progress when templates change.
3. Integrate the existing module records. Validate the selected source on the server, require an eligible state and enforce access on readback. Keep the native posting and cancellation controls. Expose linked posted costs for every job type.
4. Connect job progress, hours, outputs and historical snapshots to the workspace. Separate flock-only imports, reports and events from other work.
5. Allow company administrators to opt individual steps into inventory consumption, invoice creation or payroll posting. Verify the native result before advancing.
6. Exercise creation, completion, permissions, company boundaries, retries, migration compatibility, multi-language labels and mobile forms. Release the database, API, SpacetimeDB and web changes together.

## Operator guide

Under **Operations → Production & Jobs**, choose **Templates**. Start from **Crop farming**, **Use chicken preset**, **Manufacturing**, **Service work** or **New workflow**. Rename the workflow, move or remove steps, then save. A company can keep multiple templates. A saved edit replaces the template for future jobs. Existing jobs keep their original sequence and field definitions.

Choose **New job**, pick the workflow and supply the reference, subject, site and start date. Use **Farm events only** for a flock without a template. A company without templates can still use **New batch** for that purpose. Open the reference to see the next step. **Open jobs** in the command palette leads to the same queue.

| Starting point | Example setup | Completion |
| --- | --- | --- |
| Crop farming | Record variety at planting, then crop care and harvest | Enter the harvested weight. Add numeric inputs such as fertilizer in kg when needed. |
| Poultry | Intake, brooding, grow-out and processing | Track step quantities alongside the flock event book. Record intake, mortality and processing events separately to affect headcount. |
| Manufacturing | Prepare materials, manufacture and inspect | Link a completed transfer and manufacturing order. Confirm quality and enter the accepted pieces. |
| Service work | Agree on scope, perform work and hand over | Link the active project and completed task. Record the deliverable at handover. Add a validated timesheet or posted invoice step when required. |
| New workflow | Mix, proof and bake | Use the output unit appropriate for the product. |

A template has 2–32 ordered steps. On each step a team label describes responsibility. Native project tasks remain the place for individual assignments and due dates. Up to eight custom fields per step can capture required text, signed decimal measurements or a confirmation. Give numeric labels a unit, such as “Water used (L)”. A step with an output unit requires a positive quantity with at most six fractional digits. The final unit is optional for service work. The optional time entry is a whole number of minutes worked. It is an operational observation and does not create billable time.

## Automatic actions

Open **Templates** and expand **Team, records, automation and fields** for a step. Choose **Automatic action on completion**. The default is **None** on every starter and existing template. A step can run one action. Use separate steps to combine actions and let each department complete its own work. An action replaces the optional evidence picker with a required source of the right type. Choose accounts and journals from the current company. The operator chooses the specific order or payslip when completing the step.

| Action | Required source and setup | Effect and approval boundary |
| --- | --- | --- |
| Consume materials | An in-progress or ready-to-close manufacturing order with a bill of materials and no prior raw moves | Manufacturing consumes the entire order using its own reservations, lots, stock and cost checks. The job checks each completed raw move. Finish the product separately in Manufacturing. |
| Create draft invoice | A confirmed sales order, active sales journal, income account and receivable account | Sales and Accounting calculate all currently billable lines, including delivery rules and tax. The result is a draft customer invoice. Review, posting, collection and credit notes stay in Accounting. |
| Post approved payslip | A payslip approved in HR, without a journal entry or export intent. Choose an active general journal, expense and payable accounts. Add a separate withholding liability account whenever gross and net pay differ. | HR posts the whole payslip to the ledger on the step business date and checks the fiscal period and balance. The result must be a posted journal entry linked to the completed payslip. This action never approves a payslip or transfers funds. |

For a manufacturing run, put **Consume materials** before assembly and retain the independent quality check. For service work, add **Create draft invoice** after customer acceptance. If a team uses payroll posting, add a separate payroll step for each approved payslip to post. A job's reported quantities and minutes do not determine stock, prices or pay. Choose the correct order or payslip carefully. A full payslip may cover work on several jobs. Use **Costs** to attribute a verified expense separately.

**Require sign-off** applies before the automatic action. The signer needs the normal step permissions and the native action permissions. Existing Sales confirmation, HR approval and Accounting posting processes remain in their owning modules. Production & Jobs does not create another approval queue. The operator also needs source and result read access. Inventory requires manufacturing write plus stock move creation and write, invoicing requires journal entry creation, and payroll requires payroll confirmation. Without a withholding mapping the operator needs compensation read access to verify equal gross and net pay. Wages and session credentials are never saved in job automation records.

### If the job stays open

A saved step remains open until the native result is verified. For a pending or unclear outcome, use **Check and retry** on that step. An authorized operator can do this after a lost response or interruption. For a request requiring review, check the selected record, permissions, availability, approvals and accounting period in the owning module first. Retry uses the saved template version, company, source and business date. It checks for a receipt before dispatching again. It runs under the retrying operator's current authority. There is no unattended retry service.

Stock consumption and payslips can each be claimed once. A later delivery on a sales order can be billed by a new step after the previous invoice has been verified. A changed invoice history without the matching job marker stops the original request. A retry cannot substitute another source or silently use an edited template. If the original source or mapping cannot be restored, the step stays blocked for reconciliation. Handle corrections and reversals in the owning ERP module. The step preserves the original verified outcome.

## Controls and reporting

- Readers need an active company, membership and `farm_batch:read`. Creation and completion additionally require `farm_batch:create` and `farm_batch:write` respectively. Template setup requires company write and batch read. Sign-off requires batch write plus company write or `farm_batch:approve`. After the first step, the previous step's author cannot sign off their own work. An independent reviewer therefore needs access before such a template can run to completion.
- A step may require one source record. A user can also attach one voluntarily when none is required. The server verifies the selected record in the current company using the source module and field permissions. The reference is checked again on read. Losing access, cancellation or a failed check hides the link and leaves the saved step intact. A link verifies the chosen record's scope and status. It does not certify that the reported quantity, product or customer matches the source.
- **Open jobs** includes **Awaiting sign-off**. **Completed jobs** has every required step recorded and every configured action verified. The counts and work minutes cover all template jobs started through the current business date, across pages. **All records** also includes classic flocks and future starts. Apply a historical date on a job to review progress through that business date. Choose **Latest** to resume recording.
- Step dates run from the later of the start date and preceding completion through the company's current business date. The transaction locks the job, checks the revision and accepts only its next step. Matching retries use the original request key. Completed steps are append-only.
- **Costs** links an existing posted expense line to the whole job or to one named step. A line cannot be attributed twice. Accounting verifies the journal, expense account, source type and currency. The subtotal groups accessible verified posted lines by currency through the selected date. Step subtotals are included in the job total. The view signals unavailable lines and the existing 50-line verification limit. It does not calculate a fully allocated margin.

## ERP integration map

| Owning module | Accepted evidence | Navigation and effects |
| --- | --- | --- |
| Purchasing | Confirmed or completed purchase order | Open the order and return to linked jobs. Receiving remains in Inventory. |
| Inventory and Warehouse | Completed stock transfer | Open the transfer and return to linked jobs. Stock movements, lots and reservations use the native transfer. |
| Manufacturing | Completed production order or an active order for consumption | Open the order and return to linked jobs. Materials, work orders, cost and output posting use the native order. Poultry also retains its existing processing action. |
| Projects | Active project or completed task | Project pages show linked jobs. Task links open the filtered task list. Use native assignment, scheduling and milestones. |
| Projects and time | Validated timesheet | Open the timesheet in Projects. Its validation, billing and staff identity stay in the source module. |
| Sales | Confirmed or completed sales order | Open the order and return to linked jobs. Use the sales workflow for fulfillment. |
| HR and Payroll | Approved payslip for posting | Open the payslip and verified journal entry. HR owns wage calculation, approval and payment. |
| Accounting | Posted customer invoice or a newly generated draft | Open the invoice and return to linked jobs. Collections remain in Accounting. |
| Expenses and Accounting | Posted vendor bill, expense report or expense journal line | Link a verified line to a job or step and open the original posting or expense report. |
| Navigation and Assistant | Authorized job list and creation form | Search for production or service jobs. Existing flock event actions continue to target poultry records. |

Source detail pages show up to ten most recent associated jobs. No customer data or financial amounts are copied into a template. A company record is required at the time of selection. The established `/farm-batches` route, API namespace and `farm_batch` permission keys keep existing links and roles usable. The add-on activation check remains suspended for Production & Jobs and Distributor while payments are pending.

## Rollout and acceptance

Apply PostgreSQL application migrations 64 and 65, publish the matching SpacetimeDB module including the invoice retry guard, then release the API and web application. Migration 65 adds the durable per-step request, unique source claims and receipt status. Keep templates with automated steps disabled until all components are current. Migration 64 introduces template versions, step history and the source-record index, and adds a nullable workflow reference to existing batches. It does not convert previous flocks. The application rollback check covers the additive schema. An older client cannot manage the new job types.

Before enabling production traffic, use a test company with native ERP data. Run one of each starting template and verify both directions of the source links, a denied user, an approved handoff between two operators, an edited template with a running job, and an inaccessible record after a company switch. Compare stock, payroll, sales and journal balances before and after recording a step. Only native transactions should change them. Reconcile one poultry flock using [the existing acceptance checks](farm-batches-alpha.md).

For each automatic action in a test company, deny the step to an unauthorized role and try an ineligible source. Complete the step with an authorized account. Confirm one set of raw stock moves, one draft invoice or one posted payroll entry as appropriate. Repeat the request and compare the IDs and balances. Check a later partial delivery, a closed payroll period, a withholding mismatch and an unavailable source. Verify that changing an active template preserves a running job’s mappings.
