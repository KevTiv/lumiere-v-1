import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
import { stateName } from "@lumiere/query-hooks/hooks/order-to-cash"
import type { ModuleAction } from "./reviewed-module-actions"

type Builder = NonNullable<ModuleAction["build"]>
type Options = Partial<Pick<ModuleAction, "permission" | "field" | "organizationOnly" | "allowed" | "outcomes" | "requires" | "verify">>

function lifecycle(module: string, resource: string, capability: string, defaults: Options = {}) {
  return (label: string, from: string, to: string, build: Builder, options: Options = {}): ModuleAction =>
    ({ module, resource, capability, label, from, to, field: "state", build, ...defaults, ...options })
}

const lead = lifecycle("crm", "leads", "lead", { organizationOnly: true })
function lockable(row: Record<string, unknown>) {
  const state = stateName(row.state)
  return !!state && state !== "done" && state !== "cancelled"
}
const sales = lifecycle("sales", "sale-orders", "sale_order")
const purchase = lifecycle("purchasing", "purchase-orders", "purchase_order")
const batch = lifecycle("warehouse", "picking-batches", "stock_picking_batch")
const manufacturing = lifecycle("manufacturing", "mrp-productions", "mrp_production")
const leave = lifecycle("hr", "leave-requests", "hr_leave", { permission: "approve" })
const expense = lifecycle("expenses", "expense-sheets", "hr_expense_sheet", { permission: "approve" })
const subscription = lifecycle("subscriptions", "subscriptions", "subscription")
const proposal = lifecycle("proposals", "proposals", "proposal", { field: "status" })
const event = lifecycle("calendar", "calendar-events", "calendar_event", { organizationOnly: true })
const report = lifecycle("reports", "financial-reports", "financial_report")
const form = lifecycle("settings", "form-config-fields", "form_configuration", {
  field: "isEnabled", organizationOnly: true, permission: "update",
})
const proposalStatus = (status: string): Builder =>
  (proposalId, companyId) => command("update_proposal_status", { companyId, proposalId, status })
const eventStatus = (state: string): Builder => eventId =>
  command("update_calendar_event", { eventId, params: stdbParamsToJson({ state }, "UpdateCalendarEventParams") })
const fieldEnabled = (isEnabled: boolean): Builder => (_, __, row) => command("update_form_field", {
  configurationId: BigInt(String(row.configurationId)), fieldId: String(row.fieldId),
  params: stdbParamsToJson({ isEnabled, expectedUpdatedAtMicros:
    Number((row.updatedAt as { microsSinceUnixEpoch?: unknown })?.microsSinceUnixEpoch ?? row.updatedAt) }, "UpdateFormFieldParams"),
})

// Every edge is an explicit native command. Dependencies such as reserved stock,
// accounting periods, approval policies and quality gates remain native checks.
export const lifecycleActions: readonly ModuleAction[] = [
  lead("Qualify lead", "new", "qualified", leadId =>
    command("update_lead", { leadId, params: stdbParamsToJson({ state: "qualified" }, "UpdateLeadParams") })),
  lead("Convert qualified lead to customer", "qualified", "converted", (leadId, companyId) =>
    command("convert_lead_to_customer", { leadId, params: stdbParamsToJson({
      companyId, createContact: true, createOpportunity: false, customerRank: 1,
    }, "ConvertLeadParams") }), {
      requires: row => row.partnerId === null, verify: row => /^[1-9]\d*$/.test(String(row.partnerId)),
    }),
  sales("Lock sales order", "false", "true", orderId => command("lock_sale_order", { orderId }), { field: "isLocked", requires: lockable }),
  sales("Unlock sales order", "true", "false", orderId => command("unlock_sale_order", { orderId }), { field: "isLocked" }),
  purchase("Mark purchase quotation sent", "draft", "sent", orderId => command("send_purchase_order", { orderId })),
  purchase("Confirm sent purchase order", "sent", "purchase", orderId => command("confirm_purchase_order", { orderId }), { allowed: ["toapprove"] }),
  purchase("Cancel purchase order", "draft", "cancelled", orderId => command("cancel_purchase_order", { orderId }), { allowed: ["sent", "toapprove", "purchase"] }),
  purchase("Lock purchase order", "false", "true", orderId => command("lock_purchase_order", { orderId }), { field: "isLocked", requires: lockable }),
  purchase("Unlock purchase order", "true", "false", orderId => command("unlock_purchase_order", { orderId }), { field: "isLocked" }),
  batch("Complete picking batch", "inprogress", "done", batchId => command("complete_picking_batch", { batchId })),
  batch("Cancel picking batch", "draft", "cancelled", batchId => command("cancel_picking_batch", { batchId }), { permission: "cancel", allowed: ["inprogress"] }),
  manufacturing("Start manufacturing order", "confirmed", "progress", (moId, companyId) =>
    command("start_manufacturing_order", { companyId, moId }), { allowed: ["planned"] }),
  manufacturing("Record all remaining production", "progress", "toclose", (moId, companyId, row) =>
    command("produce_manufacturing_order", { companyId, moId, qtyProducing: Number(row.productQty) - Number(row.qtyProduced) }), {
      requires: row => Number.isFinite(row.productQty) && Number.isFinite(row.qtyProduced) && Number(row.productQty) > Number(row.qtyProduced),
      verify: (row, before) => row.productQty === before.productQty && row.qtyProduced === before.productQty,
    }),
  manufacturing("Finish manufacturing order", "toclose", "done", (moId, companyId) =>
    command("finish_manufacturing_order", { companyId, moId })),
  manufacturing("Cancel manufacturing order", "confirmed", "cancelled", (moId, companyId) =>
    command("cancel_manufacturing_order", { companyId, moId }), { allowed: ["draft", "planned"] }),
  lifecycle("manufacturing", "quality-checks", "quality_check")("Pass visual quality check", "inprogress", "completed",
    (checkId, companyId) => command("pass_quality_check", { companyId, checkId, measure: null, note: null, picture: null }), {
      field: "status", requires: row => row.toleranceMin === null && row.toleranceMax === null,
      verify: row => row.qualityState === "pass",
    }),
  lifecycle("farm-batches", "mrp-workorders", "mrp_workorder")("Finish work order", "progress", "done",
    (workorderId, companyId) => command("finish_workorder", { companyId, workorderId })),
  lifecycle("accounting", "account-assets", "account_asset")("Close fixed asset", "running", "close",
    (assetId, companyId) => command("close_account_asset", { companyId, assetId })),
  leave("Approve leave request", "confirm", "validated", (leaveId, companyId) =>
    command("approve_leave", { companyId, leaveId }), { outcomes: ["validatedone"], allowed: ["validatedone"] }),
  leave("Refuse leave request", "confirm", "refused", (leaveId, companyId) =>
    command("refuse_leave", { companyId, leaveId }), { allowed: ["validatedone"] }),
  lifecycle("projects", "projects", "project_project")("Archive project", "true", "false",
    projectId => command("set_project_active", { projectId, active: false }), { field: "active" }),
  expense("Approve expense sheet", "submitted", "approved", sheetId => command("approve_expense_sheet", { sheetId })),
  expense("Refuse expense sheet", "submitted", "refused", sheetId =>
    command("refuse_expense_sheet", { sheetId, params: stdbParamsToJson({}, "RefuseExpenseSheetParams") })),
  subscription("Pause subscription", "active", "paused", (subscriptionId, companyId) =>
    command("pause_subscription", { companyId, subscriptionId, params: stdbParamsToJson({}, "PauseSubscriptionParams") })),
  subscription("Resume subscription", "paused", "active", (subscriptionId, companyId) =>
    command("resume_subscription", { companyId, subscriptionId, params: stdbParamsToJson({}, "ResumeSubscriptionParams") })),
  subscription("Close billed subscription", "active", "closed", (subscriptionId, companyId) =>
    command("close_subscription", { companyId, subscriptionId, params: stdbParamsToJson({ noCharge: false }, "CloseSubscriptionParams") }),
    { permission: "delete", requires: row => Number(row.invoiceCount) > 0 }),
  lifecycle("pos", "pos-configs", "pos_config")("Deactivate register", "true", "false",
    configId => command("deactivate_pos_config", { configId }), { field: "isActive" }),
  lifecycle("crm", "helpdesk-tickets", "helpdesk_ticket")("Close Helpdesk ticket", "inprogress", "closed",
    ticketId => command("close_ticket", { ticketId }), { organizationOnly: true, permission: "update" }),
  proposal("Send proposal for review", "draft", "review", proposalStatus("review")),
  proposal("Return proposal to draft", "review", "draft", proposalStatus("draft"), { allowed: ["rejected"] }),
  proposal("Submit reviewed proposal", "review", "submitted", proposalStatus("submitted")),
  proposal("Return submitted proposal to review", "submitted", "review", proposalStatus("review")),
  proposal("Award approved proposal", "submitted", "awarded", proposalStatus("awarded"),
    { requires: row => !!row.awardApprovedAt && !!row.awardApprovedBy }),
  proposal("Reject proposal", "review", "rejected", proposalStatus("rejected"), { allowed: ["submitted"] }),
  proposal("Archive proposal", "awarded", "archived", proposalStatus("archived"), { allowed: ["rejected", "draft"] }),
  lifecycle("documents", "documents", "document")("Release my document lock", "true", "false",
    documentId => command("unlock_document", { documentId }), { field: "isLocked" }),
  event("Confirm public event", "draft", "confirmed", eventStatus("confirmed"), { allowed: ["cancelled"] }),
  event("Cancel public event", "confirmed", "cancelled", eventStatus("cancelled")),
  report("Register PDF report export", "generated", "exported", (reportId, companyId) =>
    command("export_financial_report", { companyId, reportId, params: stdbParamsToJson({ exportFormat: "pdf" }, "ExportFinancialReportParams") }),
    { verify: row => row.exportFormat === "pdf" }),
  report("Archive exported report", "exported", "archived", (reportId, companyId) => command("archive_financial_report", { companyId, reportId })),
  form("Disable form field", "true", "false", fieldEnabled(false)),
  form("Enable form field", "false", "true", fieldEnabled(true)),
]
