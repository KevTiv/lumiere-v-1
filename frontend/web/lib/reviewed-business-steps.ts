import type { QueryRow as Row } from "@lumiere/query-hooks/http"
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
import { canReviewDrawer, drawerDecision, posActorHex } from "@lumiere/query-hooks/hooks/pos-drawer"
import { buildPostParams, buildReimburseParams } from "../app/(modules)/expenses/expense-report-finance"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { buildTaskStateCommand } from "@lumiere/query-hooks/hooks/task-state-command"
import { canChangeWarehouseTask, warehouseTaskSources, type WarehouseTaskTarget } from "./warehouse-task-transitions"
import type { ModuleAction } from "./reviewed-module-actions"

export type StepFields = Record<string, string>
export type Controls = readonly (readonly [string, string, "id" | "date" | "amount" | "text"])[]
const journalFields: Controls = [
  ["journalId", "Journal ID", "id"], ["payableAccountId", "Payable account ID", "id"],
]

export function checkStepFields(controls: Controls, fields: StepFields) {
  for (const [key,label,type] of controls) {
    const value = fields[key]?.trim()
    if (!value || value.length > 200 ||
      (type === "id" && !parseStrictU64(value)) ||
      (type === "amount" && (!/^\d+(?:\.\d{1,6})?$/.test(value) || !Number.isFinite(Number(value)))) ||
      (type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value))) throw new Error(`Check ${label.toLowerCase()}.`)
  }
}

// A null owner means shared work. A masked owner or transfer cannot be verified.
function warehouseAssignment(row: Row, actor: string) {
  const identity = identityHex(actor)
  return !!identity && (row.userId === null || identityHex(row.userId) === identity) &&
    (row.pickingId === null || !!parseRecordId(row.pickingId))
}

const task = (label: string, status: WarehouseTaskTarget): ModuleAction => ({
  module: "warehouse", resource: "warehouse-tasks", capability: "warehouse_task", permission: "update",
  label, field: "state", from: warehouseTaskSources[status][0].replaceAll("_", ""), to: status.replaceAll("_", ""),
  allowed: warehouseTaskSources[status].slice(1).map(state => state.replaceAll("_", "")),
  requires: (row, scope) => canChangeWarehouseTask(row.state, status) &&
    warehouseAssignment(row, scope.actorIdentity),
  // The reducer claims shared work in the same transaction. The target state
  // alone cannot prove which operator won a concurrent start.
  verify: (row, before, _, scope) => row.state === status && warehouseAssignment(before, scope.actorIdentity) &&
    identityHex(row.userId) === identityHex(scope.actorIdentity) && row.pickingId === before.pickingId,
  build: (taskId, companyId, row, _, fields) => {
    const actor = identityHex(fields.actorIdentity)
    if (!actor || !warehouseAssignment(row, actor)) throw new Error("Review the current warehouse assignment.")
    const snapshot = {
      organizationId: String(row.organizationId), companyId: String(companyId), taskId: String(taskId),
      actor, expectedState: row.state, expectedUserId: row.userId === null ? null : identityHex(row.userId),
      expectedPickingId: row.pickingId === null ? null : String(parseRecordId(row.pickingId)), status,
    }
    return command("update_warehouse_task_status", { companyId, taskId, newStatus: `reviewed-v1:${JSON.stringify(snapshot)}` })
  },
})
const device = (label: string, from: string, status: string, allowed?: string[]): ModuleAction => ({
  module: "inventory", resource: "iot-devices", capability: "iot_device", label, field: "status",
  from, to: status.toLowerCase(), allowed,
  build: deviceId => command("update_device_status", { deviceId, status }),
})

const expense = {
  module: "expenses", capability: "hr_expense_sheet", resource: "expense-sheets", field: "state", permission: "post",
  grants: [["account_move","read"], ["account_move","create"]],
} as const
const pos = { module: "pos", resource: "pos-sessions", capability: "pos_session", field: "state" } as const
function reviewDrawer(approve: boolean): ModuleAction {
  return {
    ...pos, label: approve ? "Approve drawer close" : "Reject drawer close", permission: "approve",
    grants: [["pos_config","read"], ["pos_config","write"]], controls: [["reason","Review reason","text"]],
    from: "closingcontrol", to: approve ? "closed" : "opened",
    requires: (row, scope) => {
      const current = drawerDecision(row)
      return !!current && canReviewDrawer(current, scope.actorIdentity)
    },
    build: (sessionId, companyId, row, _, fields) => {
      const current = drawerDecision(row)
      if (!current) throw new Error("Missing drawer count.")
      return command("review_pos_session_close", { sessionId, companyId, requestId: current.requestId,
        approve, reviewReason: fields.reason })
    },
    verify: (row, before, fields, scope) => {
      const prior = drawerDecision(before)
      const saved = drawerDecision(row)
      return !!saved && saved.requestId === prior?.requestId && saved.status === (approve ? "approved" : "rejected") &&
        saved.counted === prior.counted && saved.reviewedBy === posActorHex(scope.actorIdentity) && saved.reviewReason === fields.reason
    },
  }
}

const projectTask = (label: string, from: string, target: string, allowed?: string[]): ModuleAction => ({
  module: "projects", resource: "tasks", capability: "project_task", field: "state",
  label, from, to: target.toLowerCase(), allowed,
  build: taskId => buildTaskStateCommand(taskId, target),
})
const timesheet = {
  module: "projects", resource: "timesheets", capability: "project_timesheet", permission: "validate",
  field: "validationStatus", requires: (row: Row) => !!parseStrictU64(row.projectId) &&
    typeof row.unitAmount === "number" && Number.isFinite(row.unitAmount) && row.unitAmount > 0,
  verify: (row: Row, before: Row) => row.projectId === before.projectId && row.unitAmount === before.unitAmount &&
    JSON.stringify(row.date) === JSON.stringify(before.date),
} as const

function unbilledTimesheet(row: Row) {
  return timesheet.requires(row) && row.timesheetInvoiceId === null && row.isTimerRunning === false &&
    stbTimestampMicros(row.date) !== null && stbTimestampMicros(row.writeDate) !== null
}

function timestampAdvanced(before: unknown, after: unknown) {
  const start = stbTimestampMicros(before)
  const end = stbTimestampMicros(after)
  return start !== null && end !== null && end > start
}

function inventoryIssue(row: Row) {
  const source = row.exceptionType === "short_atp" ? row.quantId :
    row.exceptionType === "expired_lot" ? row.lotId :
    row.exceptionType === "open_qc" ? row.qualityCheckId : null
  const id = parseRecordId(source)
  return !!id && row.dedupeKey === `${row.exceptionType}:${id}` &&
    typeof row.summary === "string" && !!row.summary.trim() && stbTimestampMicros(row.detectedAt) !== null
}

export const resolveInventoryException: ModuleAction = {
  module: "inventory", label: "Resolve inventory exception", resource: "inventory-exceptions",
  capability: "stock_quant", permission: "update", field: "state", from: "open", to: "resolved",
  requires: row => inventoryIssue(row) && row.resolvedAt === null,
  build: (exceptionId, companyId) => command("resolve_inventory_exception", { companyId, exceptionId }),
  verify: (row, before) => inventoryIssue(row) &&
    ["dedupeKey", "summary", "productId", "locationId", "quantId", "lotId", "qualityCheckId"].every(key => row[key] === before[key]) &&
    stbTimestampMicros(row.detectedAt) === stbTimestampMicros(before.detectedAt) &&
    timestampAdvanced(before.detectedAt, row.resolvedAt),
}

const agreement = {
  module: "distributor", resource: "consignment-agreements", capability: "purchase_order",
  grants: [["consignment_agreement", "read"]],
} as const
const agreementLinks = ["partnerId", "productId", "warehouseId"]
function linkedAgreement(row: Row) {
  const created = stbTimestampMicros(row.createDate)
  const written = stbTimestampMicros(row.writeDate)
  return created !== null && written !== null && written >= created &&
    agreementLinks.every(key => !!parseRecordId(row[key]))
}
function sameAgreement(row: Row, before: Row) {
  return linkedAgreement(row) && agreementLinks.every(key => row[key] === before[key]) &&
    stbTimestampMicros(row.createDate) === stbTimestampMicros(before.createDate)
}
export function canReceiveConsignment(row: Row) {
  return linkedAgreement(row) && row.state === "active"
}
export const activateConsignmentAgreement: ModuleAction = {
  ...agreement, label: "Activate consignment agreement", field: "state", from: "draft", to: "active",
  requires: linkedAgreement,
  build: (agreementId, companyId) => command("activate_consignment_agreement", { companyId, agreementId }),
  verify: (row, before) => sameAgreement(row, before) && timestampAdvanced(before.writeDate, row.writeDate),
}

export const businessSteps: readonly ModuleAction[] = [
  task("Start warehouse task", "in_progress"),
  task("Finish warehouse task", "done"),
  task("Cancel warehouse task", "cancelled"),
  device("Record device pairing", "offline", "Pairing", ["error"]),
  device("Mark device online", "pairing", "Online", ["connectednoserver", "offline", "error"]),
  device("Record device error", "online", "Error", ["pairing", "connectednoserver"]),
  device("Mark device offline", "online", "Offline", ["pairing", "error", "connectednoserver"]),
  {
    ...expense, label: "Post expense sheet", from: "approved", to: "posted",
    controls: [...journalFields, ["defaultExpenseAccountId", "Expense account ID", "id"], ["accountingDate", "Accounting date", "date"]],
    build: (sheetId, _, __, ___, fields) => {
      const input = buildPostParams(String(sheetId), fields)
      if (!input) throw new Error("Check the expense journal and accounts.")
      return command("post_expense_sheet", { sheetId, params: stdbParamsToJson(input.params, "PostExpenseSheetParams") })
    },
    verify: row => !!parseStrictU64(row.accountMoveId) && row.postedMove === true,
  },
  {
    ...expense, label: "Reimburse expense sheet in full", from: "posted", to: "done",
    controls: [...journalFields, ["liquidityAccountId", "Liquidity account ID", "id"], ["paymentDate", "Payment date", "date"]],
    requires: row => !!parseStrictU64(row.accountMoveId) && row.postedMove === true && !row.reimbursementMoveId,
    build: (sheetId, _, __, ___, fields) => {
      const input = buildReimburseParams(String(sheetId), fields)
      if (!input) throw new Error("Check the reimbursement accounts.")
      return command("create_expense_reimbursement_payment", { sheetId, params: stdbParamsToJson(input.params, "CreateExpenseReimbursementParams") })
    },
    verify: (row, before) => row.accountMoveId === before.accountMoveId && !!parseStrictU64(row.reimbursementMoveId) &&
      row.reimbursementMoveId !== row.accountMoveId && row.postedMove === true && row.postedReimbursement === true,
  },
  {
    module: "fleet", label: "Assign vehicle driver", resource: "fleet-vehicles", capability: "fleet_vehicle", field: "driverId",
    from: "empty", to: "assigned", controls: [["employeeId", "Driver employee ID", "id"]],
    build: (vehicleId, companyId, _, __, fields) => command("update_fleet_vehicle", { vehicleId, companyId,
      params: stdbParamsToJson({ driverId: { some: { some: BigInt(fields.employeeId) } } }, "UpdateFleetVehicleParams") }),
    verify: (row, _, fields) => parseStrictU64(row.driverId) === parseStrictU64(fields.employeeId),
  },
  {
    module: "fleet", label: "Unassign vehicle driver", resource: "fleet-vehicles", capability: "fleet_vehicle", field: "driverId",
    from: "assigned", to: "empty",
    build: (vehicleId, companyId) => command("update_fleet_vehicle", { vehicleId, companyId,
      params: stdbParamsToJson({ driverId: { some: { none: [] } } }, "UpdateFleetVehicleParams") }),
  },
  {
    ...agreement, label: "Receive vendor-owned stock", permission: "read",
    grants: [...agreement.grants, ["stock_quant","create"], ["stock_quant","read"], ["warehouse","read"], ["stock_location","read"]],
    field: "consignedQuantity", from: "stock", to: "stock",
    controls: [["quantity", "Quantity received", "amount"], ["cost", "Unit cost", "amount"]],
    requires: row => canReceiveConsignment(row) && !!parseRecordId(row.stockLocation) && Number.isFinite(row.consignedQuantity),
    build: (agreementId, companyId, row, _, fields) => {
      if (!(Number(fields.quantity) > 0)) throw new Error("Choose a positive receipt quantity.")
      return command("receive_consignment_stock", { companyId, params: stdbParamsToJson({
        agreementId, locationId: BigInt(String(row.stockLocation)), quantity: Number(fields.quantity), cost: Number(fields.cost),
      }, "ReceiveConsignmentStockParams") })
    },
    verify: (row, before, fields) => row.state === "active" && sameAgreement(row, before) &&
      stbTimestampMicros(row.writeDate) === stbTimestampMicros(before.writeDate) && row.stockLocation === before.stockLocation &&
      Number(row.consignedQuantity) > Number(before.consignedQuantity) &&
      Math.abs(Number(row.consignedQuantity) - Number(before.consignedQuantity) - Number(fields.quantity)) < 1e-9,
  },
  {
    ...pos, label: "Submit drawer count", from: "opened", to: "closed", outcomes: ["closingcontrol"],
    grants: [["pos_config","read"], ["pos_session","close"]],
    controls: [["counted", "Cash counted", "amount"], ["reason", "Count or variance note", "text"]],
    requires: (row, scope) => !!scope.actorIdentity && posActorHex(row.userId) === posActorHex(scope.actorIdentity) &&
      drawerDecision(row) !== null && drawerDecision(row)?.status !== "pending",
    build: (sessionId, companyId, _, __, fields) => command("request_pos_session_close", { sessionId, companyId,
      requestId: fields.requestId, cashRegisterBalanceEndReal: Number(fields.counted), varianceReason: fields.reason }),
    verify: (row, _, fields, scope) => {
      const saved = drawerDecision(row)
      return !!saved && saved.requestId === fields.requestId && saved.counted === Number(fields.counted) &&
        saved.reason === fields.reason && saved.requestedBy === posActorHex(scope.actorIdentity)
    },
  },
  reviewDrawer(true), reviewDrawer(false),
  projectTask("Request project task changes", "inprogress", "ChangesRequested"),
  projectTask("Resume project task", "changesrequested", "InProgress", ["approved"]),
  projectTask("Approve project task", "inprogress", "Approved"),
  projectTask("Finish approved project task", "approved", "Done"),
  projectTask("Cancel project task", "inprogress", "Cancelled", ["changesrequested", "approved"]),
  {
    ...timesheet, label: "Validate timesheet", from: "draft", to: "validated",
    build: (id, companyId) => command("validate_timesheets", {
      params: stdbParamsToJson({ companyId, timesheetIds: [id] }, "ValidateTimesheetsParams"),
    }),
  },
  {
    ...timesheet, label: "Reject timesheet", from: "draft", allowed: ["submitted"], to: "rejected",
    controls: [["reason", "Reason for rejection", "text"]],
    build: (id, companyId, _, __, fields) => command("reject_timesheets", {
      params: stdbParamsToJson({ companyId, timesheetIds: [id], reason: fields.reason }, "RejectTimesheetsParams"),
    }),
  },
  {
    ...timesheet, label: "Reopen timesheet", from: "rejected", allowed: ["validated"], to: "draft",
    requires: unbilledTimesheet,
    verify: (row, before) => timesheet.verify(row, before) && unbilledTimesheet(row) &&
      timestampAdvanced(before.writeDate, row.writeDate),
    controls: [["reason", "Reason for reopening", "text"]],
    build: (id, companyId, _, __, fields) => command("reopen_timesheets", {
      params: stdbParamsToJson({ companyId, timesheetIds: [id], reason: fields.reason }, "ReopenTimesheetsParams"),
    }),
  },
  {
    module: "hr", resource: "leave-requests", capability: "hr_leave", permission: "update",
    label: "Reset leave request to draft", field: "state", from: "refused", allowed: ["confirm", "validatedone"], to: "draft",
    build: (leaveId, companyId) => command("reset_leave_to_draft", { leaveId, companyId }),
  },
  {
    module: "hr", resource: "leave-requests", capability: "hr_leave", permission: "approve",
    label: "Cancel approved leave", field: "state", from: "validated", to: "cancelled",
    controls: [["reason", "Cancellation reason", "text"]],
    build: (leaveId, companyId, _, __, fields) => command("cancel_approved_leave", { leaveId, companyId, reason: fields.reason }),
  },
]

export function drawerSummary(row: Row) {
  const count = drawerDecision(row)
  if (count?.status !== "pending") return ""
  return `Counted ${count.counted} · Expected ${count.expected} · Variance ${count.variance} · ${count.reason}`
}
