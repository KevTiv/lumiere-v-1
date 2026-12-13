// Generated from pinned @lumiere/contracts by node scripts/generate-state-registry.mjs.
// Edit the field manifest in the generator. Preserve declaration order from SpacetimeDB.
import { defineStateDomain } from "./state-decoder"

export const STATE_REGISTRY_VERSION = 1

export const saleOrderState = defineStateDomain({
  field: "sale_order.state",
  ids: ["Draft", "Sent", "Sale", "Done", "Cancelled", "ToApprove"],
  aliases: { Cancel: "Cancelled" },
})
export type SaleOrderStateId = (typeof saleOrderState.ids)[number]

export const fiscalYearState = defineStateDomain({
  field: "account_fiscal_year.state",
  ids: ["Draft", "Running", "Closed", "Locked"],
})
export type FiscalYearStateId = (typeof fiscalYearState.ids)[number]

export const posOrderState = defineStateDomain({
  field: "pos_order.state",
  ids: ["Draft", "Paid", "Done", "Invoiced", "Cancelled"],
  aliases: { Cancel: "Cancelled" },
})
export type PosOrderStateId = (typeof posOrderState.ids)[number]

export const accountMoveState = defineStateDomain({
  field: "account_move.state",
  ids: ["Draft", "Posted", "Cancelled"],
  aliases: { Cancel: "Cancelled" },
})
export type AccountMoveStateId = (typeof accountMoveState.ids)[number]

export const purchaseOrderState = defineStateDomain({
  field: "purchase_order.state",
  ids: ["Draft", "Sent", "ToApprove", "Purchase", "Done", "Cancelled"],
  aliases: { Cancel: "Cancelled" },
})
export type PurchaseOrderStateId = (typeof purchaseOrderState.ids)[number]

export const purchaseOrderLineState = defineStateDomain({
  field: "purchase_order_line.state",
  ids: ["Draft", "Confirmed", "Done", "Cancelled"],
})
export type PurchaseOrderLineStateId = (typeof purchaseOrderLineState.ids)[number]

export const purchaseRequisitionState = defineStateDomain({
  field: "purchase_requisition.state",
  ids: ["Draft", "Sent", "InProgress", "Approved", "Cancelled", "Closed"],
})
export type PurchaseRequisitionStateId = (typeof purchaseRequisitionState.ids)[number]

export const purchaseInvoiceStatus = defineStateDomain({
  field: "purchase_order.invoice_status",
  ids: ["No", "Partial", "Invoiced"],
})
export type PurchaseInvoiceStatusId = (typeof purchaseInvoiceStatus.ids)[number]

export const expenseState = defineStateDomain({
  field: "hr_expense.state",
  ids: ["Draft", "Submitted", "Approved", "Posted", "Done", "Refused"],
})
export type ExpenseStateId = (typeof expenseState.ids)[number]

export const expenseSheetState = defineStateDomain({
  field: "expense_sheet.state",
  ids: ["Draft", "Submitted", "Approved", "Posted", "Done", "Refused"],
})
export type ExpenseSheetStateId = (typeof expenseSheetState.ids)[number]

export const reportState = defineStateDomain({
  field: "financial_report.state",
  ids: ["Draft", "Generated", "Exported", "Archived"],
})
export type ReportStateId = (typeof reportState.ids)[number]

export const manufacturingOrderState = defineStateDomain({
  field: "mrp_production.state",
  ids: ["Draft", "Confirmed", "Planned", "Progress", "ToClose", "Done", "Cancelled"],
  aliases: { Cancel: "Cancelled" },
})
export type ManufacturingOrderStateId = (typeof manufacturingOrderState.ids)[number]

export const fleetVehicleStatus = defineStateDomain({
  field: "fleet_vehicle.status",
  ids: ["Active", "Idle", "Maintenance", "Offline"],
})
export type FleetVehicleStatusId = (typeof fleetVehicleStatus.ids)[number]

export const fleetInspectionOutcome = defineStateDomain({
  field: "fleet_inspection.outcome",
  ids: ["Passed", "Failed", "AttentionRequired"],
})
export type FleetInspectionOutcomeId = (typeof fleetInspectionOutcome.ids)[number]

export const hrLeaveState = defineStateDomain({
  field: "hr_leave.state",
  ids: ["Draft", "Confirm", "Refused", "Validated", "ValidatedOne", "Cancelled"],
})
export type HrLeaveStateId = (typeof hrLeaveState.ids)[number]

export const hrContractState = defineStateDomain({
  field: "hr_contract.state",
  ids: ["New", "Open", "Expired", "Cancelled"],
})
export type HrContractStateId = (typeof hrContractState.ids)[number]

export const hrPayslipState = defineStateDomain({
  field: "hr_payslip.state",
  ids: ["Draft", "Verify", "Done", "Cancelled"],
})
export type HrPayslipStateId = (typeof hrPayslipState.ids)[number]

export const projectTaskState = defineStateDomain({
  field: "project_task.state",
  ids: ["InProgress", "ChangesRequested", "Approved", "Cancelled", "Done"],
})
export type ProjectTaskStateId = (typeof projectTaskState.ids)[number]

export const workflowInstanceState = defineStateDomain({
  field: "workflow_instance.state",
  ids: ["Active", "Completed", "Cancelled", "Failed"],
  aliases: { Complete: "Completed", Exception: "Failed" },
})
export type WorkflowInstanceStateId = (typeof workflowInstanceState.ids)[number]

export const workflowVersionStatus = defineStateDomain({
  field: "workflow_version.status",
  ids: ["Draft", "Published", "Retired"],
})
export type WorkflowVersionStatusId = (typeof workflowVersionStatus.ids)[number]
