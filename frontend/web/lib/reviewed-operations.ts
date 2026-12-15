import type { QueryRow as Row } from "@lumiere/query-hooks/http"
import { encodeIdentity, stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stateName } from "@lumiere/query-hooks/hooks/order-to-cash"
import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
import type { ModuleAction } from "./reviewed-module-actions"

function micros(value: unknown) {
  const raw = value && typeof value === "object" ? (value as Row).microsSinceUnixEpoch : value
  const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0
}

function identity(value: unknown): string {
  if (value && typeof value === "object" && "some" in value) value = value.some
  if (value && typeof value === "object" && "__identity__" in value) value = value.__identity__
  return typeof value === "string" && /^(?:0x)?[0-9a-f]{64}$/i.test(value)
    ? value.replace(/^0x/i, "").toLowerCase() : ""
}

// Opportunity flags, closure time and loss reason are derived together. Do not
// treat an absent (field-restricted) value as an open deal or a cleared reason.
function opportunityState(row: Row) {
  if (!parseStrictU64(row.stageId)) return
  if (row.isWon === false && row.isLost === false && row.dateClosed === null && row.lostReasonId === null) return "Open"
  if (!micros(row.dateClosed)) return
  if (row.isWon === true && row.isLost === false && row.lostReasonId === null) return "Won"
  if (row.isLost === true && row.isWon === false && parseStrictU64(row.lostReasonId)) return "Lost"
}

function opportunity(result: "Won" | "Lost", reopen = false): ModuleAction {
  const won = result === "Won"
  const desired = reopen ? "Open" : result
  return {
    module: "crm", resource: "opportunities", capability: "opportunity",
    label: reopen ? `Reopen ${result.toLowerCase()} opportunity` : `Mark opportunity ${result.toLowerCase()}`,
    field: won ? "isWon" : "isLost", from: String(reopen), to: String(!reopen),
    controls: won ? [["stageId", reopen ? "Open stage ID" : "Won stage ID", "id"]]
      : reopen ? [] : [["lostReasonId", "Loss reason ID", "id"]],
    requires: row => opportunityState(row) === (reopen ? result : "Open"),
    build: (opportunityId, companyId, _, __, fields) => command("update_opportunity", {
      opportunityId, companyId,
      params: stdbParamsToJson({
        desiredState: { tag: desired },
        // The reducer checks the stage's organization and won flag. A loss
        // leaves the stage alone and sets the Option<Option<u64>> reason.
        ...(won && { stageId: BigInt(fields.stageId) }),
        ...(desired === "Lost" && { lostReasonId: { some: { some: BigInt(fields.lostReasonId) } } }),
      }, "UpdateOpportunityParams"),
    }),
    verify: (row, before, fields) => opportunityState(row) === desired &&
      parseStrictU64(row.stageId) === parseStrictU64(won ? fields.stageId : before.stageId) &&
      (desired !== "Lost" || parseStrictU64(row.lostReasonId) === parseStrictU64(fields.lostReasonId)),
  }
}

const ticket = {
  module: "crm", resource: "helpdesk-tickets", capability: "helpdesk_ticket",
  organizationOnly: true, permission: "update",
} as const

function openTicket(row: Row) {
  return !!parseStrictU64(row.teamId) && !!parseStrictU64(row.stageId) &&
    (row.userId === null || !!identity(row.userId)) && row.closedAt === null &&
    ["new", "inprogress", "onhold"].includes(stateName(row.state).replaceAll("_", ""))
}

function sameQueue(row: Row, before: Row) {
  return openTicket(row) && row.teamId === before.teamId && row.stageId === before.stageId
}

function priority(urgent: boolean): ModuleAction {
  return {
    ...ticket, label: urgent ? "Escalate Helpdesk ticket to urgent" : "Restore normal Helpdesk priority",
    field: "priority", from: urgent ? "normal" : "urgent", allowed: urgent ? ["low", "high"] : ["high"],
    to: urgent ? "urgent" : "normal", requires: openTicket,
    build: ticketId => command("update_ticket", {
      ticketId, params: stdbParamsToJson({ priority: { tag: urgent ? "Urgent" : "Normal" } }, "UpdateTicketParams"),
    }),
    verify: (row, before) => sameQueue(row, before) && stateName(row.state) === stateName(before.state) &&
      identity(row.userId) === identity(before.userId),
  }
}

function projectTime(field: "allowTimesheets" | "allowTimesheetTimer", enabled: boolean): ModuleAction {
  const timer = field === "allowTimesheetTimer"
  const other = timer ? "allowTimesheets" : "allowTimesheetTimer"
  return {
    module: "projects", resource: "projects", capability: "project_project",
    label: `${enabled ? "Enable" : "Disable"} project ${timer ? "timesheet timer" : "timesheets"}`,
    field, from: String(!enabled), to: String(enabled),
    // Enable time entry before starting timers. Disable in the reverse order.
    requires: row => row.active === true && row[field] === !enabled && row[other] === timer,
    build: (projectId, companyId) => command("update_project", {
      projectId, params: stdbParamsToJson({ companyId, [field]: enabled }, "UpdateProjectParams"),
    }),
    verify: (row, before) => row.active === true && row[field] === enabled && row[other] === before[other],
  }
}

function taskDeadline(date: string) {
  const timestamp = Date.parse(date) * 1000
  if (!micros(timestamp)) throw new Error("Check the task deadline.")
  return timestamp
}

// update_product also refreshes the display name and price aliases. Refuse a
// flag-only edit if it would silently normalize divergent or hidden values.
function editableProduct(row: Row) {
  return row.active === true && typeof row.name === "string" && row.displayName === row.name &&
    typeof row.saleOk === "boolean" && typeof row.purchaseOk === "boolean" &&
    Number.isFinite(row.listPrice) && row.publicPrice === row.listPrice &&
    row.price === row.listPrice && row.lstPrice === row.listPrice
}

function product(field: "saleOk" | "purchaseOk", enabled: boolean): ModuleAction {
  const other = field === "saleOk" ? "purchaseOk" : "saleOk"
  return {
    module: "products", resource: "products", capability: "product", organizationOnly: true,
    label: `${enabled ? "Enable" : "Disable"} product ${field === "saleOk" ? "sales" : "purchasing"}`,
    field, from: String(!enabled), to: String(enabled), requires: editableProduct,
    build: productId => command("update_product", {
      productId, params: stdbParamsToJson({ [field]: enabled }, "UpdateProductParams"),
    }),
    verify: (row, before) => editableProduct(row) && row[other] === before[other] &&
      row.name === before.name && row.listPrice === before.listPrice,
  }
}

function editableDocument(row: Row, actor: string) {
  return row.isDeleted === false && row.isLocked === true && !!identity(actor) && identity(row.lockedBy) === identity(actor) &&
    (row.lockedUntil === null || micros(row.lockedUntil) > Date.now() * 1000) &&
    (row.folderId === null || !!parseStrictU64(row.folderId)) &&
    (row.currentVersionId === null || !!parseStrictU64(row.currentVersionId)) && Number.isSafeInteger(row.versionCount)
}

function documentEdit(field: "name" | "description"): ModuleAction {
  return {
    module: "documents", resource: "documents", capability: "document",
    label: field === "name" ? "Rename locked document" : "Update locked document description",
    field, from: "text", to: "input", input: `New document ${field}`,
    requires: (row, scope) => editableDocument(row, scope.actorIdentity),
    build: (documentId, _, __, text) => command("update_document", {
      documentId, params: stdbParamsToJson({ [field]: text }, "UpdateDocumentParams"),
    }),
    verify: (row, before, _, scope) => editableDocument(row, scope.actorIdentity) &&
      row.folderId === before.folderId && row.currentVersionId === before.currentVersionId && row.versionCount === before.versionCount,
  }
}

export const operationActions: readonly ModuleAction[] = [
  opportunity("Won"), opportunity("Lost"), opportunity("Won", true), opportunity("Lost", true),
  {
    ...ticket, label: "Assign and start Helpdesk ticket", field: "state", from: "new", allowed: ["onhold"], to: "inprogress",
    controls: [["agentId", "Team member identity (64 hex digits)", "text"]], requires: openTicket,
    build: (ticketId, _, __, ___, fields) => {
      const agent = identity(fields.agentId)
      if (!agent) throw new Error("Check the team member identity.")
      return command("assign_ticket", { ticketId, agentId: encodeIdentity(agent) })
    },
    verify: (row, before, fields) => sameQueue(row, before) && !!identity(fields.agentId) &&
      identity(row.userId) === identity(fields.agentId),
  },
  priority(true), priority(false),
  projectTime("allowTimesheets", true), projectTime("allowTimesheetTimer", true),
  projectTime("allowTimesheetTimer", false), projectTime("allowTimesheets", false),
  {
    module: "projects", resource: "tasks", capability: "project_task", label: "Schedule project task deadline",
    field: "dateDeadline", from: "empty", to: "timestamp", controls: [["deadline", "Deadline (UTC)", "date"]],
    requires: row => !!parseStrictU64(row.projectId) && row.isClosed === false &&
      ["inprogress", "changesrequested"].includes(stateName(row.state).replaceAll("_", "")),
    build: (taskId, companyId, _, __, fields) => command("update_task", {
      taskId, params: stdbParamsToJson({
        companyId, dateDeadline: { some: { some: { microsSinceUnixEpoch: taskDeadline(fields.deadline) } } },
      }, "UpdateTaskParams"),
    }),
    verify: (row, before, fields) => row.isClosed === false && row.projectId === before.projectId &&
      stateName(row.state) === stateName(before.state) && micros(row.dateDeadline) === taskDeadline(fields.deadline),
  },
  product("saleOk", true), product("saleOk", false), product("purchaseOk", true), product("purchaseOk", false),
  documentEdit("name"), documentEdit("description"),
]
