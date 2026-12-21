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

export interface DeliveryAttemptInspection {
  id: string
  attemptKind: string
  objectRevision?: string
  queueJobId?: string
  workerId?: string
  errorCategory: string | null
  hasResponseFingerprint: boolean
  runtimeRevision?: string
  when: Date | null
}

export interface DeliveryReceiptInspection {
  kind: string
  objectRevision?: string
  runtimeRevision?: string
  queueJobId?: string
  hasQueueEffectReceipt: boolean
  when: Date | null
}

function rowObject(value: unknown): RunRow | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RunRow)
    : null
}

function deliveryAttempts(row: RunRow): DeliveryAttemptInspection[] {
  const raw = field(row, "attempts")
  if (!Array.isArray(raw)) return []
  const out: DeliveryAttemptInspection[] = []
  for (const item of raw) {
    const entry = rowObject(item)
    if (!entry) continue
    const id = parseRecordId(entry.id)
    const attemptKind = enumTag(field(entry, "attemptKind"))
    if (!id || !attemptKind) continue
    out.push({
      id: id.toString(),
      attemptKind,
      objectRevision: parseStrictU64(field(entry, "objectRevision"))?.toString(),
      queueJobId: parseRecordId(field(entry, "queueJobId"))?.toString(),
      workerId: parseRecordId(field(entry, "workerId"))?.toString(),
      errorCategory: text(field(entry, "errorCategory")),
      hasResponseFingerprint: entry.hasResponseFingerprint === true,
      runtimeRevision: parseStrictU64(field(entry, "runtimeRevision"))?.toString(),
      when: workflowDate(entry, "recordedAt"),
    })
  }
  return out
}

function deliveryReceipts(row: RunRow): DeliveryReceiptInspection[] {
  const raw = field(row, "receipts")
  if (!Array.isArray(raw)) return []
  const out: DeliveryReceiptInspection[] = []
  for (const item of raw) {
    const entry = rowObject(item)
    if (!entry) continue
    const kind = enumTag(field(entry, "kind"))
    if (!kind) continue
    out.push({
      kind,
      objectRevision: parseStrictU64(field(entry, "objectRevision"))?.toString(),
      runtimeRevision: parseStrictU64(field(entry, "runtimeRevision"))?.toString(),
      queueJobId: parseRecordId(field(entry, "queueJobId"))?.toString(),
      hasQueueEffectReceipt: entry.hasQueueEffectReceipt === true,
      when: workflowDate(entry, "createdAt"),
    })
  }
  return out
}

export function deliveryProblem(row: RunRow) {
  const status = enumTag(field(row, "statusTag") ?? row.status)
  if (status !== "ReconciliationRequired" && status !== "DeadLettered") return null
  const guarantee = enumTag(field(row, "deliveryGuaranteeTag") ?? field(row, "deliveryGuarantee"))
  const queueStatus = enumTag(field(row, "queueStatus"))
  const summary = text(field(row, "errorSummary"))
  const http = /^Webhook HTTP ([1-5]\d\d)$/.exec(summary ?? "")?.[1]
  const outboxRevision = parseStrictU64(row.revision)
  const queueRevision = parseStrictU64(field(row, "queueRevision"))
  const attemptCount = parseStrictU64(field(row, "attemptCount"))
  const maxAttempts = parseStrictU64(field(row, "maxAttempts"))
  const attempts = deliveryAttempts(row)
  const receipts = deliveryReceipts(row)
  const canRetry =
    status === "DeadLettered" &&
    guarantee === "ExternallyIdempotent" &&
    queueStatus === "DeadLettered" &&
    queueRevision !== undefined
  const canCancel =
    outboxRevision !== undefined &&
    queueRevision !== undefined &&
    queueStatus !== "Completed" &&
    queueStatus !== "Cancelled"
  return {
    id: parseRecordId(row.id)?.toString(),
    instanceId: parseRecordId(field(row, "instanceId"))?.toString(),
    job: parseRecordId(field(row, "queueJobId"))?.toString(),
    action: text(field(row, "actionKey")),
    step: text(field(row, "stepName")) ?? text(field(row, "nodeKey")),
    nodeKey: text(field(row, "nodeKey")),
    token: parseRecordId(field(row, "tokenId"))?.toString(),
    when: workflowDate(row, "completedAt") ?? workflowDate(row, "createdAt"),
    reconciliation: status === "ReconciliationRequired",
    deliveryGuarantee: guarantee,
    nonIdempotent: guarantee === "NonIdempotent",
    queueStatus,
    outboxRevision,
    queueRevision,
    attemptCount: attemptCount?.toString(),
    maxAttempts: maxAttempts?.toString(),
    attempts,
    receipts,
    canRetry,
    canCancel,
    http,
    errorCategory:
      http != null
        ? `Webhook HTTP ${http}`
        : summary === "Final lease expired without delivery confirmation"
          ? summary
          : null,
  }
}

export function deliveryCancelTarget(row: RunRow, company: number | null | undefined) {
  const companyId = parseRecordId(company)
  const outboxId = parseRecordId(row.id)
  const problem = deliveryProblem(row)
  if (
    !companyId ||
    parseRecordId(field(row, "companyId")) !== companyId ||
    !outboxId ||
    !problem ||
    !problem.canCancel ||
    problem.outboxRevision === undefined ||
    problem.queueRevision === undefined
  ) {
    return null
  }
  return {
    companyId,
    outboxId,
    expectedOutboxRevision: problem.outboxRevision,
    expectedQueueRevision: problem.queueRevision,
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
