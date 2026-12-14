import { getRowField as field, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stdbTimestampToDate } from "@lumiere/erp-shared/timestamp-values"
import {
  accountMoveDetailHref,
  accountPaymentHref,
  purchaseOrderHref,
  saleOrderHref,
  stockPickingHref,
} from "@lumiere/erp-shared/record-links"
import { enumTag, instanceStateTag } from "../../../lib/workflow-enum"

export type RunRow = RowValueMap

// The API can return multiple authorized companies. Runtime rows, unlike global
// definitions, always need an exact company before rendering or taking action.
export function inRunScope(row: RunRow, organization: unknown, company: unknown) {
  const orgId = parseRecordId(organization)
  const companyId = parseRecordId(company)
  return Boolean(
    orgId &&
      companyId &&
      parseRecordId(field(row, "organizationId")) === orgId &&
      parseRecordId(field(row, "companyId")) === companyId,
  )
}

export function subjectHref(model: string, id: bigint): string | null {
  switch (model) {
    case "sale_order":
      return saleOrderHref(id)
    case "purchase_order":
      return purchaseOrderHref(id)
    case "stock_picking":
      return stockPickingHref(id)
    case "account_payment":
      return accountPaymentHref(id)
    case "account_move":
      return accountMoveDetailHref(id)
    default:
      return null
  }
}

function text(value: unknown): string | null {
  if (typeof value === "object" && value && "some" in value) value = value.some
  return typeof value === "string" && value.trim() ? value.trim() : null
}

export function workflowDate(row: RunRow, key: string) {
  const value = field(row, key)
  return stdbTimestampToDate(value && typeof value === "object" && "some" in value ? value.some : value)
}

export function runRows(instance: RunRow, rows: readonly RunRow[]) {
  const id = parseRecordId(instance.id)
  if (!id) return []
  return rows.filter(
    (row) =>
      parseRecordId(row.id) &&
      parseRecordId(field(row, "instanceId")) === id &&
      inRunScope(row, field(instance, "organizationId"), field(instance, "companyId")),
  )
}

export function runDecisions(instance: RunRow, rows: readonly RunRow[]) {
  const version = parseRecordId(field(instance, "workflowVersionId"))
  const visited = new Set<string>()
  const tokenNodes = new Map<string, string>()
  const decisions = runRows(instance, rows)
    .map((row) => {
      const from = text(field(row, "priorNodeKey"))
      const to = text(field(row, "nextNodeKey"))
      const eventVersion = parseRecordId(field(row, "workflowVersionId"))
      if (version && eventVersion === version) {
        if (from) visited.add(from)
        if (to) visited.add(to)
        const tokenId = parseStrictU64(field(row, "resultTokenId"))
        if (to && tokenId) tokenNodes.set(String(tokenId), to)
      }
      return {
        id: parseRecordId(row.id)!,
        when: workflowDate(row, "recordedAt"),
        version: eventVersion?.toString(),
        revision: parseStrictU64(field(row, "nextRevision"))?.toString(),
        command: enumTag(field(row, "commandKindTag") ?? field(row, "commandKind")),
        state: instanceStateTag(field(row, "nextInstanceState")),
        denied: enumTag(field(row, "authorizationOutcome")) === "Denied",
        hasReceipt: row.hasDomainReceipt === true || Boolean(text(field(row, "domainReceipt"))),
        from,
        to,
      }
    })
    .sort((a, b) => (a.id === b.id ? 0 : a.id > b.id ? -1 : 1))
  return { decisions, visited, tokenNodes }
}

export function deliveryProblem(row: RunRow) {
  const status = enumTag(row.status)
  if (status !== "ReconciliationRequired" && status !== "DeadLettered") return null
  const http = /^Webhook HTTP ([1-5]\d\d)$/.exec(text(field(row, "errorSummary")) ?? "")?.[1]
  return {
    id: parseRecordId(row.id)?.toString(),
    instanceId: parseRecordId(field(row, "instanceId"))?.toString(),
    job: parseRecordId(field(row, "queueJobId"))?.toString(),
    action: text(field(row, "actionKey")),
    token: parseRecordId(field(row, "tokenId"))?.toString(),
    when: workflowDate(row, "completedAt") ?? workflowDate(row, "createdAt"),
    reconciliation: status === "ReconciliationRequired",
    http,
  }
}

export function activeRunTarget(row: RunRow, company: number | null | undefined) {
  const companyId = parseRecordId(company)
  const instanceId = parseRecordId(row.id)
  const revision = parseRecordId(row.revision)
  if (
    !companyId ||
    parseRecordId(field(row, "companyId")) !== companyId ||
    !instanceId ||
    !revision ||
    instanceStateTag(row.state) !== "Active"
  )
    return null
  return { companyId, instanceId, expectedRevision: revision }
}

export function pendingTimerTarget(row: RunRow, company: number | null | undefined) {
  const companyId = parseRecordId(company)
  const timerId = parseRecordId(row.id)
  const revision = parseStrictU64(row.revision)
  const instanceId = parseRecordId(field(row, "instanceId"))
  if (
    !companyId ||
    parseRecordId(field(row, "companyId")) !== companyId ||
    !timerId ||
    !instanceId ||
    revision === undefined ||
    enumTag(row.status) !== "Pending"
  )
    return null
  const instanceRevision = parseRecordId(field(row, "instanceRevision"))
  return {
    instanceId,
    params: { companyId, timerId, expectedTimerRevision: revision },
    instanceRevision: row.instanceActive === true ? instanceRevision : undefined,
    due: workflowDate(row, "dueAt"),
  }
}
