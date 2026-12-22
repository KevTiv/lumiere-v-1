import { stbTimestampMicros, stbTimestampToExactIso } from "@lumiere/erp-shared/stb-timestamp"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { hrLeaveStateTag, isDeletedLeave, type HrLeaveEffectProjection, type HrLeaveStateTag } from "@lumiere/query-hooks/hooks/hr-leave-approval"

export type LeaveAction = "submit" | "approve" | "refuse" | "reset"
type LeaveFields = {
  leaveTypeId?: unknown
  dateFrom?: unknown
  dateTo?: unknown
  numberOfDays?: unknown
}
type LeaveRow = HrLeaveEffectProjection & LeaveFields & {
  date_from?: unknown
  date_to?: unknown
  leave_type_id?: unknown
}

export function leaveTarget(row: LeaveRow, action: LeaveAction, organizationId: bigint, companyId: bigint) {
  const id = parseRecordId(row.id)
  const state = hrLeaveStateTag(row.state)
  if (!id || isDeletedLeave(row)
    || parseRecordId(row.organizationId ?? row.organization_id) !== organizationId
    || parseRecordId(row.companyId ?? row.company_id) !== companyId) return
  const allowed = action === "submit" ? state === "Draft"
    : state === "Confirm" || state === "ValidatedOne" || (state === "Refused" && action === "reset")
  if (!allowed || !state) return
  return { id, state }
}

type Review = { revision: string | null; resubmitted: boolean; state: string }

/** Pin the selection before opening the dialog. Never replace a displayed
 * revision with a fresher one between reading the comparison and voting. */
export function bindLeaveReview(row: LeaveRow, action: LeaveAction, organizationId: bigint, companyId: bigint, review: Review) {
  const target = leaveTarget(row, action, organizationId, companyId)
  if (!target || target.state !== hrLeaveStateTag(review.state)) return
  const revision = parseRecordId(review.revision)
  if (!revision && (review.revision !== null || review.resubmitted)) return
  const expected: HrLeaveStateTag[] = action === "submit" ? ["Confirm"]
    : action === "reset" ? ["Draft"]
    : action === "refuse" ? ["Refused"]
    : target.state === "ValidatedOne" ? ["Validated"] : ["ValidatedOne", "Validated"]
  const needsReview = review.resubmitted || (action === "submit" && !!revision)
  const dual = target.state === "ValidatedOne" || Number(row.numberOfDays ?? row.number_of_days) > 5
  return {
    ...target,
    expected,
    needsReview,
    // Preserve first-submission commands for older clients and ordinary single-stage leave.
    versioned: !!revision && (needsReview || dual || action === "reset"),
    payload: { leaveId: target.id.toString(), expectedRevision: revision?.toString() },
  }
}

function timestamp(value: unknown) {
  return stbTimestampMicros(value) ?? stbTimestampMicros({ microsSinceUnixEpoch: value })
}

function day(micros: bigint | null) {
  return stbTimestampToExactIso({ microsSinceUnixEpoch: micros })?.slice(0, 10)
}

export function correctionDefaults(row: LeaveRow) {
  return {
    leaveTypeId: parseRecordId(row.leaveTypeId ?? row.leave_type_id)?.toString(),
    dateFrom: day(timestamp(row.dateFrom ?? row.date_from)),
    dateTo: day(timestamp(row.dateTo ?? row.date_to)),
    numberOfDays: Number(row.numberOfDays ?? row.number_of_days),
  }
}

function correctedDate(value: unknown, original: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const previous = timestamp(original)
  // Editing duration alone must retain sub-day precision on imported requests.
  return day(previous) === value ? previous : stbTimestampMicros(value)
}

export function leaveCorrection(row: LeaveRow, fields: LeaveFields) {
  const leaveTypeId = parseRecordId(fields.leaveTypeId)
  const dateFrom = correctedDate(fields.dateFrom, row.dateFrom ?? row.date_from)
  const dateTo = correctedDate(fields.dateTo, row.dateTo ?? row.date_to)
  const numberOfDays = typeof fields.numberOfDays === "string" || typeof fields.numberOfDays === "number"
    ? Number(fields.numberOfDays) : NaN
  if (!leaveTypeId || dateFrom === null || dateTo === null || dateTo < dateFrom
    || !Number.isFinite(numberOfDays) || numberOfDays <= 0) return
  return {
    leaveTypeId: leaveTypeId.toString(),
    dateFrom: dateFrom.toString(),
    dateTo: dateTo.toString(),
    numberOfDays,
  }
}
