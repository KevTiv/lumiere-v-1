// Generated from pinned @lumiere/contracts by node scripts/generate-state-registry.mjs.
// Edit the field manifest in the generator. Preserve declaration order from SpacetimeDB.
import { defineStateDomain } from "./state-decoder"

export const STATE_REGISTRY_VERSION = 1

export const accountPeriodState = defineStateDomain({
  field: "account_period.state",
  ids: ["Draft", "Open", "Closed"],
})
export type AccountPeriodStateId = (typeof accountPeriodState.ids)[number]

export const accountBudgetState = defineStateDomain({
  field: "crossovered_budget.state",
  ids: ["Draft", "Confirm", "Validate", "Done", "Cancel"],
})
export type AccountBudgetStateId = (typeof accountBudgetState.ids)[number]

export const accountAssetState = defineStateDomain({
  field: "account_asset.state",
  ids: ["Draft", "Running", "Close", "Removed"],
})
export type AccountAssetStateId = (typeof accountAssetState.ids)[number]

export const accountPaymentState = defineStateDomain({
  field: "account_payment.state",
  ids: ["NotPaid", "Paid", "Partial", "Reversed", "InvoicingLegacy"],
})
export type AccountPaymentStateId = (typeof accountPaymentState.ids)[number]

export const paymentTransactionStatus = defineStateDomain({
  field: "payment_transaction.status",
  ids: ["Draft", "Posted", "Reversed", "Voided"],
})
export type PaymentTransactionStatusId = (typeof paymentTransactionStatus.ids)[number]

export const paymentDirection = defineStateDomain({
  field: "payment_transaction.direction",
  ids: ["Inbound", "Outbound"],
})
export type PaymentDirectionId = (typeof paymentDirection.ids)[number]

export const paymentProviderCode = defineStateDomain({
  field: "payment_account.provider_code",
  ids: ["Mtn", "Orange", "Airtel", "Mpesa", "Moov", "Wave", "Cash", "Bank", "Other"],
})
export type PaymentProviderCodeId = (typeof paymentProviderCode.ids)[number]

export const accountMoveType = defineStateDomain({
  field: "account_move.move_type",
  ids: ["Entry", "OutInvoice", "OutRefund", "InInvoice", "InRefund", "InternalTransfer"],
})
export type AccountMoveTypeId = (typeof accountMoveType.ids)[number]

export const landedCostState = defineStateDomain({
  field: "stock_landed_cost.state",
  ids: ["Draft", "Posted", "Cancelled"],
})
export type LandedCostStateId = (typeof landedCostState.ids)[number]

export const supplierIntakeState = defineStateDomain({
  field: "supplier_intake_request.state",
  ids: ["Draft", "Submitted", "UnderReview", "Approved", "Rejected", "OnHold", "Onboarded"],
})
export type SupplierIntakeStateId = (typeof supplierIntakeState.ids)[number]

export const manufacturingWorkorderState = defineStateDomain({
  field: "mrp_workorder.state",
  ids: ["Pending", "Ready", "Progress", "Done", "Cancel"],
})
export type ManufacturingWorkorderStateId = (typeof manufacturingWorkorderState.ids)[number]

export const humanTaskStatus = defineStateDomain({
  field: "workflow_human_task.status",
  ids: ["Open", "Claimed", "Approved", "Rejected", "Completed", "Invalidated", "Cancelled"],
})
export type HumanTaskStatusId = (typeof humanTaskStatus.ids)[number]

export const humanTaskAssignment = defineStateDomain({
  field: "workflow_human_task.assignment",
  ids: ["AnyCandidate", "SingleCandidate", "AllCandidates"],
})
export type HumanTaskAssignmentId = (typeof humanTaskAssignment.ids)[number]

export const humanTaskDecision = defineStateDomain({
  field: "workflow_human_task.decision",
  ids: ["Approve", "Reject", "Complete"],
})
export type HumanTaskDecisionId = (typeof humanTaskDecision.ids)[number]

export const messageBatchStatus = defineStateDomain({
  field: "message_batch.status",
  ids: ["Draft", "PendingApproval", "Approved", "Rejected", "Partial", "Completed", "Cancelled"],
})
export type MessageBatchStatusId = (typeof messageBatchStatus.ids)[number]

export const messageBatchChannel = defineStateDomain({
  field: "message_batch.channel",
  ids: ["Sms", "WhatsApp", "Email", "InApp"],
})
export type MessageBatchChannelId = (typeof messageBatchChannel.ids)[number]

export const operationalMessageStatus = defineStateDomain({
  field: "operational_message.status",
  ids: ["Draft", "Copied", "Queued", "Sent", "Delivered", "Failed", "Cancelled"],
})
export type OperationalMessageStatusId = (typeof operationalMessageStatus.ids)[number]

export const operationalMessageChannel = defineStateDomain({
  field: "operational_message.channel",
  ids: ["Sms", "WhatsApp", "Email", "InApp"],
})
export type OperationalMessageChannelId = (typeof operationalMessageChannel.ids)[number]

export const contactIdentityKind = defineStateDomain({
  field: "contact_phone_identity.kind",
  ids: ["Primary", "WhatsApp", "MobileMoney"],
})
export type ContactIdentityKindId = (typeof contactIdentityKind.ids)[number]

export const contactVerificationState = defineStateDomain({
  field: "contact_phone_identity.verification_state",
  ids: ["Unverified", "Pending", "Verified", "Failed", "OptedOut"],
})
export type ContactVerificationStateId = (typeof contactVerificationState.ids)[number]

export const crmConversationChannel = defineStateDomain({
  field: "crm_conversation.channel",
  ids: ["Sms", "WhatsApp", "Email", "InApp"],
})
export type CrmConversationChannelId = (typeof crmConversationChannel.ids)[number]

export const helpdeskTicketState = defineStateDomain({
  field: "helpdesk_ticket.state",
  ids: ["New", "InProgress", "OnHold", "Closed", "Cancelled"],
})
export type HelpdeskTicketStateId = (typeof helpdeskTicketState.ids)[number]

export const ticketPriority = defineStateDomain({
  field: "helpdesk_ticket.priority",
  ids: ["Low", "Normal", "High", "Urgent"],
})
export type TicketPriorityId = (typeof ticketPriority.ids)[number]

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
