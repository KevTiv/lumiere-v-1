import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

import { optionalProjection } from "./optional-projection"
import { resolveUniqueRow, type CanonicalRecordRef } from "./operation-effect"

const writeResources = {
  calendar_sync: "project_project",
  payroll_export: "hr_payroll",
  e_invoice: "account_move",
} as const

export type DeliveryType = keyof typeof writeResources
export type DeliveryScope = { organizationId: bigint; companyId: bigint }
type ScopedRow = {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
}
export type DeliveryProject = ScopedRow & { active?: unknown }
export type DeliveryForm = {
  projectId?: unknown
  intentType?: unknown
  idempotencyKey?: unknown
  summary?: unknown
  start?: unknown
  end?: unknown
  documentId?: unknown
  documentSha256?: unknown
}
export type DeliveryProjection = ScopedRow & {
  [K in
    | "status"
    | "payload"
    | "intentType"
    | "intent_type"
    | "projectId"
    | "project_id"
    | "idempotencyKey"
    | "idempotency_key"
    | "attemptCount"
    | "attempt_count"
    | "lastError"
    | "last_error"
    | "appliedAt"
    | "applied_at"
    | "resultRef"
    | "result_ref"]?: unknown
}

export function allowedDeliveryTypes(
  can: (resource: string, action: "create" | "write") => boolean,
): DeliveryType[] {
  if (!can("project_integration_intent", "create")) return []
  return (Object.keys(writeResources) as DeliveryType[]).filter((type) => can(writeResources[type], "write"))
}

function inScope(row: ScopedRow, scope: DeliveryScope) {
  return (
    scope.organizationId > 0n &&
    scope.companyId > 0n &&
    parseStrictU64(row.organizationId ?? row.organization_id) === scope.organizationId &&
    parseStrictU64(row.companyId ?? row.company_id) === scope.companyId
  )
}

export function deliveryProject(row: DeliveryProject, scope: DeliveryScope) {
  return inScope(row, scope) && !!parseStrictU64(row.id) && row.active === true
}

function label(value: unknown, max: number, field: string) {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text || Array.from(text).length > max || /\p{Cc}/u.test(text)) {
    throw new Error(`${field} requires 1 to ${max} characters without control characters.`)
  }
  return text
}

function utcSecond(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value.slice(0, -1) + ".000Z"
  ) {
    throw new Error("Enter a valid UTC time, for example 2030-01-15T10:00:00Z.")
  }
  return value
}

/** Build only the provider's allowed fields, even when the form has switched types. */
function deliveryPayload(type: DeliveryType, form: DeliveryForm) {
  if (type === "calendar_sync") {
    const summary = label(form.summary, 256, "Calendar summary")
    const start = utcSecond(form.start)
    const end = utcSecond(form.end)
    if (end <= start) throw new Error("The calendar event must end after it starts.")
    return { summary, start, end }
  }
  const documentId = form.documentId
  const digest = form.documentSha256
  if (
    typeof documentId !== "string" ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(documentId) ||
    documentId === "." ||
    documentId === ".."
  ) {
    throw new Error("Use a staged document ID of 1 to 128 letters, digits, periods, underscores or hyphens.")
  }
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("Enter the staged document’s SHA-256 digest as 64 lowercase hexadecimal characters.")
  }
  return {
    provider: type === "payroll_export" ? "payroll_bridge" : "einvoice_bridge",
    document_id: documentId,
    document_sha256: digest,
  }
}

export function projectDeliveryInput(
  scope: DeliveryScope,
  projects: readonly DeliveryProject[],
  allowed: readonly DeliveryType[],
  form: DeliveryForm,
) {
  const projectId = parseStrictU64(form.projectId)
  if (!projectId || !projects.some((row) => deliveryProject(row, scope) && parseStrictU64(row.id) === projectId)) {
    throw new Error("Select an active project in this company.")
  }
  const intentType = allowed.find((type) => type === form.intentType)
  if (!intentType) throw new Error("Select a delivery type you are authorized to queue.")
  const idempotencyKey = label(form.idempotencyKey, 128, "Idempotency key")
  const payload = JSON.stringify(deliveryPayload(intentType, form))
  if (new TextEncoder().encode(payload).length > (intentType === "calendar_sync" ? 4096 : 1024)) {
    throw new Error("The delivery exceeds the provider’s size limit.")
  }
  return { companyId: scope.companyId, projectId, intentType, idempotencyKey, payload }
}

function validAppliedTime(value: unknown) {
  const micros =
    typeof value === "number" || typeof value === "bigint" || (typeof value === "string" && /^\d+$/.test(value))
      ? stbTimestampMicros({ microsSinceUnixEpoch: value })
      : stbTimestampMicros(value)
  return micros != null && micros > 0n
}

export function deliveryProjectId(row: DeliveryProjection) {
  return parseStrictU64(optionalProjection(row.projectId ?? row.project_id))
}

/** Historic "applied" values came from a stub. A missing or contradictory
 * projection can never prove a successful delivery. */
export function projectDeliveryState(row: DeliveryProjection, scope?: DeliveryScope) {
  const type = row.intentType ?? row.intent_type
  const attempts = row.attemptCount ?? row.attempt_count
  const applied = optionalProjection(row.appliedAt ?? row.applied_at)
  const error = optionalProjection(row.lastError ?? row.last_error)
  const ref = optionalProjection(row.resultRef ?? row.result_ref)
  if (
    row.status === "unavailable" &&
    (attempts == null || parseStrictU64(attempts) === 0n) &&
    applied == null &&
    ref == null &&
    (error == null || error === "provider_unavailable")
  )
    return "unsent"

  if (
    !scope ||
    !inScope(row, scope) ||
    !parseStrictU64(row.id) ||
    !deliveryProjectId(row) ||
    typeof type !== "string" ||
    !Object.hasOwn(writeResources, type) ||
    error != null
  )
    return "review"
  if (row.status === "delivery_queued" && parseStrictU64(attempts) === 0n && applied == null && ref == null)
    return "queued"
  if (parseStrictU64(attempts) !== 1n) return "review"
  if (row.status === "delivery_claimed" && applied == null) return "claimed"
  if (
    row.status === "verified" &&
    validAppliedTime(applied) &&
    (ref == null ||
      (typeof ref === "string" &&
        !!ref.trim() &&
        !/^(stub|mock|fake|simulated|synthetic|placeholder)(?:[:_ /-]|$)/i.test(ref)))
  ) {
    return "verified"
  }
  return "review"
}

export function projectDeliveryEffect(
  rows: readonly DeliveryProjection[],
  scope: DeliveryScope,
  expected: ReturnType<typeof projectDeliveryInput>,
): CanonicalRecordRef | null {
  const row = resolveUniqueRow(
    rows,
    (item) => inScope(item, scope) && (item.idempotencyKey ?? item.idempotency_key) === expected.idempotencyKey,
  )
  if (
    !row ||
    deliveryProjectId(row) !== expected.projectId ||
    (row.intentType ?? row.intent_type) !== expected.intentType ||
    !["queued", "claimed", "verified"].includes(projectDeliveryState(row, scope))
  )
    return null
  return { resource: "project-integration-intents", id: parseStrictU64(row.id)!.toString() }
}
