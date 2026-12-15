import { businessSteps, checkStepFields, type Controls, type StepFields } from "./reviewed-business-steps"
import { financeSteps } from "./reviewed-finance-steps"
import { operationActions } from "./reviewed-operations"
import { lifecycleActions } from "./reviewed-lifecycles"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
import { stateName } from "@lumiere/query-hooks/hooks/order-to-cash"
import { advanceReviewedStep } from "@lumiere/query-hooks/hooks/reviewed-step"
import { apiFetch } from "@lumiere/query-hooks/http"
import { parseWorkBoardPage, workActionsForActor, workBoardQueryPath, type WorkBoardScope } from "@lumiere/query-hooks/hooks/work-board-model"

type Row = Record<string, unknown>
type Permission = "admin" | "validate" | "read" | "confirm" | "write" | "update" | "approve" | "cancel" | "delete" | "post" | "create" | "close"
export type ModulePermission = (resource: string, operation: Permission | "read") => boolean
type Action = ModuleAction
export type ModuleAction = {
  allowed?: string[]
  outcomes?: string[]
  controls?: Controls
  grants?: readonly (readonly [string, Permission])[]
  requires?: (row: Row, scope: WorkBoardScope) => boolean
  verify?: (row: Row, before: Row, fields: StepFields, scope: WorkBoardScope) => boolean
  decision?: "Approve" | "Reject" | "Complete"
  module: string
  label: string
  resource: string
  capability: string
  permission?: Permission
  organizationOnly?: boolean
  field: string
  from: string
  to: string
  input?: string
  build?: (id: bigint, companyId: bigint, row: Row, text: string, fields: StepFields) => ReturnType<typeof command>
}

// Only these compiled command builders can write. The assistant, the URL and
// the record being inspected cannot supply an operation or additional fields.
export const moduleActions: readonly Action[] = [
  { module: "crm", label: "Complete activity", resource: "activities", capability: "activity", organizationOnly: true,
    field: "isDone", from: "false", to: "true", build: activityId => command("complete_activity", { activityId }) },
  { module: "sales", label: "Confirm sales order", resource: "sale-orders", capability: "sale_order", permission: "confirm",
    field: "state", from: "draft", to: "sale", build: (orderId, companyId) => command("confirm_sales_order", { companyId, orderId }) },
  { module: "purchasing", label: "Confirm purchase order", resource: "purchase-orders", capability: "purchase_order",
    field: "state", from: "draft", to: "purchase", build: orderId => command("confirm_purchase_order", { orderId }) },
  { module: "inventory", label: "Resolve inventory exception", resource: "inventory-exceptions", capability: "stock_quant", permission: "update",
    field: "state", from: "open", to: "resolved", build: (exceptionId, companyId) => command("resolve_inventory_exception", { companyId, exceptionId }) },
  { module: "warehouse", label: "Start picking batch", resource: "picking-batches", capability: "stock_picking_batch",
    field: "state", from: "draft", to: "inprogress", build: batchId => command("start_picking_batch", { batchId }) },
  { module: "products", label: "Rename product", resource: "products", capability: "product", organizationOnly: true,
    field: "name", from: "text", to: "input", input: "New product name", build: (productId, _, __, name) =>
      command("update_product", { productId, params: stdbParamsToJson({ name }, "UpdateProductParams") }) },
  { module: "manufacturing", label: "Confirm manufacturing order", resource: "mrp-productions", capability: "mrp_production",
    field: "state", from: "draft", to: "confirmed", build: (moId, companyId) => command("confirm_manufacturing_order", { companyId, moId }) },
  { module: "manufacturing", label: "Start quality check", resource: "quality-checks", capability: "quality_check",
    field: "status", from: "draft", to: "inprogress", build: (checkId, companyId) => command("start_quality_check", { companyId, checkId }) },
  { module: "farm-batches", label: "Start production work order", resource: "mrp-workorders", capability: "mrp_workorder",
    field: "state", from: "ready", to: "progress", build: (workorderId, companyId) => command("start_workorder", { companyId, workorderId }) },
  { module: "accounting", label: "Confirm fixed asset", resource: "account-assets", capability: "account_asset",
    field: "state", from: "draft", to: "running", build: (assetId, companyId) => command("confirm_account_asset", { companyId, assetId }) },
  { module: "hr", label: "Submit leave request", resource: "leave-requests", capability: "hr_leave", permission: "update",
    field: "state", from: "draft", to: "confirm", build: (leaveId, companyId) => command("submit_leave", { companyId, leaveId }) },
  { module: "projects", label: "Reactivate project", resource: "projects", capability: "project_project",
    field: "active", from: "false", to: "true", build: projectId => command("set_project_active", { projectId, active: true }) },
  { module: "expenses", label: "Submit expense sheet", resource: "expense-sheets", capability: "hr_expense_sheet", permission: "update",
    field: "state", from: "draft", to: "submitted", build: sheetId => command("submit_expense_sheet", { sheetId }) },
  { module: "subscriptions", label: "Activate subscription", resource: "subscriptions", capability: "subscription",
    field: "state", from: "draft", to: "active", build: (subscriptionId, companyId) => command("activate_subscription", { companyId, subscriptionId }) },
  { module: "pos", label: "Activate register", resource: "pos-configs", capability: "pos_config",
    field: "isActive", from: "false", to: "true", build: configId => command("activate_pos_config", { configId }) },
  { module: "crm", label: "Reopen Helpdesk ticket", resource: "helpdesk-tickets", capability: "helpdesk_ticket", permission: "update",
    organizationOnly: true, field: "state", from: "closed", to: "inprogress", build: ticketId => command("reopen_ticket", { ticketId }) },
  { module: "fleet", label: "Rename fleet vehicle", resource: "fleet-vehicles", capability: "fleet_vehicle",
    field: "name", from: "text", to: "input", input: "New vehicle name", build: (vehicleId, companyId, _, name) =>
      command("update_fleet_vehicle_details", { companyId, vehicleId, params: stdbParamsToJson({ name }, "UpdateFleetVehicleDetailsParams") }) },
  { module: "inventory", label: "Resolve IoT alert", resource: "iot-alerts", capability: "iot_alert",
    field: "resolvedAt", from: "empty", to: "timestamp", build: alertId => command("resolve_iot_alert", { alertId }) },
  { module: "proposals", label: "Approve proposal for award", resource: "proposals", capability: "proposal", permission: "approve",
    field: "awardApprovedAt", from: "empty", to: "timestamp",
    build: (proposalId, companyId) => command("approve_proposal", { companyId, proposalId }) },
  { module: "documents", label: "Lock document for 5 minutes", resource: "documents", capability: "document",
    field: "isLocked", from: "false", to: "true", build: documentId => command("lock_document", { documentId, leaseSeconds: 300 }) },
  { module: "calendar", label: "Change public event location", resource: "calendar-events", capability: "calendar_event",
    organizationOnly: true, field: "location", from: "text", to: "input", input: "New event location", build: (eventId, _, __, location) =>
      command("update_calendar_event", { eventId, params: stdbParamsToJson({ location }, "UpdateCalendarEventParams") }) },
  { module: "reports", label: "Generate financial report", resource: "financial-reports", capability: "financial_report",
    field: "state", from: "draft", to: "generated", build: (reportId, companyId) => command("generate_financial_report", { companyId, reportId }) },
  { module: "approvals", label: "Claim workflow task", resource: "workflow-human-tasks", capability: "workflow_task",
    field: "status", from: "open", to: "claimed" },
  { module: "settings", label: "Change form field label", resource: "form-config-fields", capability: "form_configuration", permission: "update",
    organizationOnly: true, field: "label", from: "text", to: "input", input: "New field label",
    build: (_, __, row, label) => command("update_form_field", { configurationId: recordId(row.configurationId), fieldId: String(row.fieldId),
      params: stdbParamsToJson({ label, expectedUpdatedAtMicros: micros(row.updatedAt) }, "UpdateFormFieldParams") }) },
  { module: "settings", label: "Update active company city", resource: "companies", capability: "company",
    field: "addressCity", from: "text", to: "input", input: "New city",
    build: (_, companyId, __, addressCity) => command("update_company", { companyId, params: stdbParamsToJson({ addressCity }, "UpdateCompanyParams") }) },
  { module: "overview", label: "Mark my notification read", resource: "mail-messages", capability: "mail_message", permission: "read",
    organizationOnly: true, field: "readAt", from: "empty", to: "timestamp", build: messageId => command("mark_notification_read", { messageId }) },
  { module: "distributor", label: "Activate consignment agreement", resource: "consignment-agreements", capability: "purchase_order",
    field: "state", from: "draft", to: "active", build: (agreementId, companyId) => command("activate_consignment_agreement", { companyId, agreementId }) },
  ...lifecycleActions,
  ...businessSteps,
  ...(["Approve", "Reject", "Complete"] as const).map(decision => ({
    module: "approvals", label: `${decision} claimed workflow task`,
    resource: "workflow-human-tasks", capability: "workflow_task", field: "status",
    from: "claimed", to: { Approve: "approved", Reject: "rejected", Complete: "completed" }[decision], decision,
  })),
  ...operationActions,
  ...financeSteps,
]

function recordId(value: unknown) {
  const id = parseStrictU64(value)
  if (!id) throw new Error("Missing or invalid record ID.")
  return id
}

function micros(value: unknown) {
  const result = Number((value as Row | null)?.microsSinceUnixEpoch ?? value)
  if (!Number.isSafeInteger(result) || result <= 0) throw new Error("Missing record timestamp.")
  return result
}

export function canReview(action: Action, modules: string[], permit: ModulePermission) {
  return moduleActions.includes(action) && (modules.includes(action.module) ||
    (action.module === "approvals" && (modules.includes("workflows") || modules.includes("tasks")))) &&
    permit(action.capability, "read") && permit(action.capability, action.permission ?? "write") &&
    (!action.grants || action.grants.every(([resource, operation]) => permit(resource, operation)))
}

export interface ModuleReview {
  action: Action
  id: bigint
  scope: WorkBoardScope
  value: string
  row: Row
  revision: string
}

function identity(value: unknown) {
  if (value && typeof value === "object" && "some" in value) return identityText(value.some)
  return identityText(value)
}
function identityText(value: unknown) {
  return typeof value === "string" ? value.toLowerCase().replace(/^0x/, "") : ""
}

export function inspectModuleRecord(action: Action, id: bigint, scope: WorkBoardScope, row: Row): ModuleReview {
  if (!moduleActions.includes(action) || !row || recordId(row.id) !== id ||
      recordId(row.organizationId) !== BigInt(scope.organizationId) ||
      (!action.organizationOnly && recordId(action.resource === "companies" ? row.id : row.companyId) !== BigInt(scope.companyId)) ||
      (action.resource === "mail-messages" && (!identityText(row.recipient) || identityText(row.recipient) !== identityText(scope.actorIdentity))) ||
      (action.organizationOnly && row.companyId != null && recordId(row.companyId) !== BigInt(scope.companyId)) ||
      (action.resource === "calendar-events" && row.privacy !== "public") ||
      (action.resource === "proposals" && action.field === "awardApprovedAt" && stateName(row.status) !== "submitted") ||
      (action.resource === "form-config-fields" && (!recordId(row.configurationId) || !row.fieldId || !micros(row.updatedAt))) ||
      !Object.hasOwn(row, action.field)) throw new Error("The requested record could not be verified in this workspace.")
  const raw = row[action.field]
  const value = action.field === "driverId" ? (raw === null ? "empty" : recordId(raw) && "assigned") :
    action.field === "consignedQuantity" ? (typeof raw === "number" && Number.isFinite(raw) ? String(raw) : undefined) :
    action.input ? (typeof raw === "string" ? raw : raw === null ? "" : undefined) :
    action.to === "timestamp" ? (raw === null ? "empty" : micros(raw) && "timestamp") :
    typeof raw === "boolean" ? String(raw) : stateName(raw).replaceAll("_", "")
  if (typeof value !== "string" || (!action.input && !value)) throw new Error("The record state is unavailable.")
  return { scope, action, id, row, value, revision: JSON.stringify([scope, row]) }
}


export async function readModuleRecord(action: Action, id: bigint, scope: WorkBoardScope) {
  if (!moduleActions.includes(action)) throw new Error("Unknown action.")
  const workflow = action.resource === "workflow-human-tasks"
  const list = ["documents", "companies", "mail-messages"].includes(action.resource)
  const url = workflow ? `${workBoardQueryPath(scope)}&taskId=${id}` :
    list ? `/api/query/${action.resource}${action.resource === "documents" ? "?companyId=" + scope.companyId : ""}` :
    `/api/authoritative/${action.resource}/${id}?companyId=${scope.companyId}&includeRelations=${action.resource === "account-moves"}`
  const response = await apiFetch(url, { cache: "no-store" })
  if (!response.ok) throw new Error("The record could not be checked. Verify your company and access.")
  const body = await response.json()
  let row: Row | null = body.data
  if (workflow) {
    const matches = parseWorkBoardPage(body, scope).data.filter(item => String(item.id) === String(id))
    const task = matches[0]
    if (matches.length !== 1 || !task || !Number.isSafeInteger(task.revision) ||
        (stateName(task.status) === "open" && !workActionsForActor(task).includes("claim"))) {
      throw new Error("This workflow task is not available to claim.")
    }
    row = { ...task, allowedDecisions: workActionsForActor(task), organizationId: task.organizationId ?? task.organization_id, companyId: task.companyId ?? task.company_id }
  } else if (list) {
    // Preserve folder visibility and sharing checks on the document owner route.
    const matches = Array.isArray(body.data) ? body.data.filter((item: Row) => String(item.id) === String(id)) : []
    row = matches.length === 1 ? matches[0] : null
    if (row && action.resource === "mail-messages") {
      const metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata as Row
      row = { ...row, recipient: metadata?.recipient, readAt: metadata?.read_at ?? null }
    }
  }
  if (!row) throw new Error("No matching record is visible.")
  if (action.resource === "pos-sessions") {
    // The assistant projection verifies company ownership via the register.
    // Only the native POS reader can supply the operator's drawer details.
    inspectModuleRecord(action, id, scope, row)
    const sessions = await apiFetch("/api/query/pos-sessions", { cache: "no-store" })
    if (!sessions.ok) throw new Error("Drawer details are unavailable.")
    const { data } = await sessions.json()
    const matches = Array.isArray(data) ? data.filter(session => String(session.id) === String(id)) : []
    const session = matches[0]
    if (matches.length !== 1 || recordId(session.organizationId) !== BigInt(scope.organizationId) ||
        (session.companyId != null && recordId(session.companyId) !== BigInt(scope.companyId)) ||
        recordId(session.configId) !== recordId(row.configId) || stateName(session.state) !== stateName(row.state) ||
        !Object.hasOwn(session, "metadata") || !session.userId) {
      throw new Error("The register or drawer details changed. Review the session again.")
    }
    const { metadata, userId, orderCount, cashRegisterBalanceStart, cashRegisterBalanceEndReal,
      cashRegisterTotalEntryEncoding } = session
    row = { ...row, metadata, userId, orderCount, cashRegisterBalanceStart, cashRegisterBalanceEndReal,
      cashRegisterTotalEntryEncoding }
  }
  if (action.resource === "account-moves") row = { ...row, lines: body.relations?.lines }
  if (action.resource === "account-payments" && row.moveId) {
    const linked = await detail("account-moves", recordId(row.moveId), scope, true)
    row = { ...row, paymentMove: { ...linked.data, lines: linked.relations?.lines } }
  }
  if (action.resource === "expenses" && row.sheetId) {
    const { data: sheet } = await detail("expense-sheets", recordId(row.sheetId), scope)
    row = { ...row, sheetVerified: recordId(sheet.employeeId) === recordId(row.employeeId) &&
      recordId(sheet.currencyId) === recordId(row.currencyId) && ["draft", "submitted"].includes(stateName(sheet.state)) }
  }
  if (action.resource === "expense-sheets" && action.controls) {
    for (const [field, effect] of [["accountMoveId","postedMove"], ["reimbursementMoveId","postedReimbursement"]] as const) {
      if (!row[field]) continue
      const linked = await detail("account-moves", recordId(row[field]), scope)
      if (stateName(linked.data.state) !== "posted") throw new Error("Expense journal entry is not posted.")
      row[effect] = true
    }
  }
  if (action.field === "consignedQuantity") {
    const { data: warehouse } = await detail("warehouses", recordId(row.warehouseId), scope)
    if (warehouse.active !== true) throw new Error("The stock warehouse is inactive.")
    const location = recordId(warehouse.lotStockId)
    const result = await detail("stock-locations", location, scope, true)
    const quants = result.relations?.quants
    if (!Array.isArray(quants)) throw new Error("Stock could not be verified.")
    const owner = recordId(row.partnerId)
    const product = recordId(row.productId)
    const seen = new Set<bigint>()
    let total = 0
    for (const quant of quants) {
      if (recordId(quant.companyId) !== BigInt(scope.companyId) || recordId(quant.organizationId) !== BigInt(scope.organizationId) ||
          recordId(quant.locationId) !== location || seen.has(recordId(quant.id)) || !Object.hasOwn(quant,"ownerId") ||
          !Object.hasOwn(quant,"lotId") || !Object.hasOwn(quant,"packageId")) throw new Error("Incomplete stock details.")
      seen.add(recordId(quant.id))
      if (parseStrictU64(quant.ownerId) === owner && recordId(quant.productId) === product && !quant.lotId && !quant.packageId) {
        if (typeof quant.quantity !== "number" || !Number.isFinite(quant.quantity)) throw new Error("Missing stock quantity.")
        total += quant.quantity
      }
    }
    row.stockLocation = String(location)
    row.consignedQuantity = total
  }
  return inspectModuleRecord(action, id, scope, row)
}

async function detail(resource: string, key: bigint, scope: WorkBoardScope, relations = false) {
  const res = await apiFetch(`/api/authoritative/${resource}/${key}?companyId=${scope.companyId}&includeRelations=${relations}`, { cache: "no-store" })
  if (!res.ok) throw new Error("Linked record unavailable.")
  const body = await res.json()
  const row = body.data
  if (!row || recordId(row.id) !== key || recordId(row.organizationId) !== BigInt(scope.organizationId) ||
      recordId(row.companyId) !== BigInt(scope.companyId)) throw new Error("The linked record changed workspace.")
  return body
}

export function eligible(review: ModuleReview) {
  const { action, value, row, scope } = review
  if (action.requires && !action.requires(row, scope)) return false
  if (action.decision && (row.workAssignedToMe !== true || !Array.isArray(row.allowedDecisions) ||
      !row.allowedDecisions.includes(action.decision.toLowerCase()))) return false
  if (action.resource === "documents" && action.to === "false" &&
      identity(row.lockedBy) !== identityText(scope.actorIdentity)) return false
  return action.field === "consignedQuantity" || !!action.input || value === action.from || !!action.allowed?.includes(value)
}

/** Offer another review only for a valid outgoing transition on the same
 * authorized row. The next click performs a fresh read before dispatch. */
export function nextModuleActions(review: ModuleReview, actions: readonly Action[]) {
  return actions.filter(next => {
    if (next === review.action || next.resource !== review.action.resource || !moduleActions.includes(next)) return false
    // Activation does not read stock. Offer the stock review only after a linked
    // agreement is active. The receipt still needs its own fresh quantity check.
    if (next.field === "consignedQuantity") {
      return review.row.state === "active" &&
        [review.row.partnerId, review.row.productId, review.row.warehouseId].every(value => !!parseStrictU64(value))
    }
    try { return eligible(inspectModuleRecord(next, review.id, review.scope, review.row)) }
    catch { return false }
  })
}

export function runModuleStep(reviewed: ModuleReview, input: string, permitted: () => boolean,
  claim: (taskId: number, revision: number) => Promise<void>,
  read = () => readModuleRecord(reviewed.action, reviewed.id, reviewed.scope), supplied: StepFields = {}) {
  const { action, scope, id } = reviewed
  const text = input.trim()
  const fields: StepFields = {}
  for (const [name] of action.controls ?? []) fields[name] = supplied[name]?.trim()
  if (action.resource === "pos-sessions" && action.from === "opened") fields.requestId = crypto.randomUUID()
  if (action.decision) throw new Error("Workflow decisions require canonical task verification.")
  const matches = (current: ModuleReview) => current.action === action && current.id === id &&
    JSON.stringify(current.scope) === JSON.stringify(scope) && moduleActions.includes(action) && permitted()
  return advanceReviewedStep({
    read,
    check(current) {
      if (!matches(current) || !eligible(current) || reviewed.revision !== current.revision) {
        throw new Error("The record or your access changed. Review it again.")
      }
      if (action.controls) checkStepFields(action.controls, fields)
      if (action.input && (!text || text === current.value || text.length > 120)) throw new Error("Enter a new value.")
    },
    async write(current) {
      if (action.resource === "workflow-human-tasks") {
        if (!Number.isSafeInteger(Number(id))) throw new Error("Invalid task ID.")
        return claim(Number(id), Number(current.row.revision))
      }
      const request = action.build!(id, BigInt(scope.companyId), current.row, text, fields)
      const response = await apiFetch(request.urlPath, request.init)
      if (!response.ok) throw new Error("The ERP did not confirm the command. Check approvals and refresh.")
    },
    verified(current, result) {
      if (!matches(result) || current.value === result.value ||
          (action.field !== "consignedQuantity" && result.value !== (action.input ? text : action.to) && !action.outcomes?.includes(result.value)) ||
          (action.verify && !action.verify(result.row, current.row, fields, scope))) return false
      switch (action.resource) {
        case "workflow-human-tasks": return result.row.workAssignedToMe === true &&
          Number(result.row.revision) > Number(current.row.revision)
        case "activities": return stateName(result.row.state) === "done"
        case "documents": return action.to === "false" ? !identity(result.row.lockedBy) :
          identity(result.row.lockedBy) === identityText(scope.actorIdentity)
        case "proposals": return action.field !== "awardApprovedAt" ||
          identity(result.row.awardApprovedBy) === identityText(scope.actorIdentity)
        case "form-config-fields": return result.row.configurationId === current.row.configurationId &&
          result.row.fieldId === current.row.fieldId && micros(result.row.updatedAt) > micros(current.row.updatedAt)
        default: return true
      }
    },
  })
}

/** A decision can remove a task from the eligible inbox. Require the existing
 * workflow hook's actor-bound command receipt before declaring it complete. */
export async function decideReviewedTask(reviewed: ModuleReview, permitted: () => boolean,
  decide: (taskId: number, taskRevision: number, instanceRevision: number, decision: "Approve" | "Reject" | "Complete") => Promise<void>,
  read = () => readModuleRecord(reviewed.action, reviewed.id, reviewed.scope)) {
  const { action, id } = reviewed
  const fresh = await read()
  const taskRevision = Number(fresh.row.revision)
  const instanceRevision = Number(fresh.row.instanceRevision ?? fresh.row.instance_revision)
  if (!action.decision || !moduleActions.includes(action) || !permitted() || fresh.action !== action ||
      fresh.id !== id || !eligible(fresh) || fresh.revision !== reviewed.revision ||
      ![Number(id), taskRevision, instanceRevision].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("The workflow task or your access changed. Review it again.")
  }
  await decide(Number(id), taskRevision, instanceRevision, action.decision)
}
