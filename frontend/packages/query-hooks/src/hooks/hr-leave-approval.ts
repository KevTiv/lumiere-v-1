import { parseStrictU64 } from "@lumiere/erp-shared/u64"

import { optionalProjection } from "./optional-projection"
import { AmbiguousOperationEffectError, type CanonicalRecordRef } from "./operation-effect"

export type HrLeaveStateTag = "Draft" | "Confirm" | "ValidatedOne" | "Validated" | "Refused" | "Cancelled"

export type HrLeaveEffectProjection = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly organization_id?: unknown
  readonly companyId?: unknown
  readonly company_id?: unknown
  readonly state?: unknown
  readonly deletedAt?: unknown
  readonly deleted_at?: unknown
  readonly secondApproverId?: unknown
  readonly second_approver_id?: unknown
  readonly numberOfDays?: unknown
  readonly number_of_days?: unknown
}

/** Normalise a SATS enum cell (`"Confirm"`, `{ tag: "Confirm" }`, `{ confirm: [] }`). */
export function hrLeaveStateTag(state: unknown): string {
  if (typeof state === "string") return state
  if (state && typeof state === "object" && !Array.isArray(state)) {
    if ("tag" in state && typeof state.tag === "string") return state.tag
    const keys = Object.keys(state)
    if (keys.length === 1) return keys[0]!.charAt(0).toUpperCase() + keys[0]!.slice(1)
  }
  return ""
}

export function isDeletedLeave(row: HrLeaveEffectProjection) {
  return optionalProjection(row.deletedAt ?? row.deleted_at) != null
}

/** Presentation gate only. The reducer checks the reporting line, policy and payroll. */
export function cancellableLeaveId(
  row: HrLeaveEffectProjection,
  organizationId: bigint,
  companyId: bigint,
): bigint | undefined {
  const id = parseStrictU64(row.id)
  const days = row.numberOfDays ?? row.number_of_days
  if (!id || organizationId <= 0n || companyId <= 0n
    || parseStrictU64(row.organizationId ?? row.organization_id) !== organizationId
    || parseStrictU64(row.companyId ?? row.company_id) !== companyId
    || hrLeaveStateTag(row.state) !== "Validated"
    || isDeletedLeave(row)
    || optionalProjection(row.secondApproverId ?? row.second_approver_id) != null
    || (typeof days !== "number" && typeof days !== "string")
    || !(Number(days) > 0 && Number(days) <= 5)) return undefined
  return id
}

export function cancellationReason(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : ""
  return text && Array.from(text).length <= 500 ? text : undefined
}

/**
 * COV-09: resolve the same leave id, in the same organization and company, in
 * one of the `expected` states. Approval may land in `ValidatedOne` (first of
 * two approvals) or `Validated`, so callers pass every acceptable state.
 */
export function resolveLeaveStateEffect(
  rows: readonly HrLeaveEffectProjection[],
  organizationId: bigint,
  companyId: bigint,
  leaveId: bigint,
  expected: readonly HrLeaveStateTag[],
): CanonicalRecordRef | null {
  const matches = rows.filter((row) => parseStrictU64(row.id) === leaveId)
  if (matches.length > 1) throw new AmbiguousOperationEffectError(`Expected one leave request, found ${matches.length}`)
  const row = matches[0]
  if (!row || isDeletedLeave(row)
    || parseStrictU64(row.organizationId ?? row.organization_id) !== organizationId
    || parseStrictU64(row.companyId ?? row.company_id) !== companyId
    || !(expected as readonly string[]).includes(hrLeaveStateTag(row.state))) return null
  return { resource: "leave-requests", id: leaveId.toString() }
}
