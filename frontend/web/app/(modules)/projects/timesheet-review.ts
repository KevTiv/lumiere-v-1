import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import { identityToHex } from "@lumiere/ui/lib/identity-label"
import { operationalDay, scopedById, type CompanyScope } from "../../../components/operational-followups-model"

export type TimesheetAction = "validate" | "reject" | "resubmit"

interface Review {
  kind: string
  organizationId: string
  companyId: string
  subjectId: string
  state: string
  revision: string | null
  resubmitted: boolean
  canCorrect?: boolean
  rejectionId?: string | null
}

export function eligibleTimesheet(
  row: RowValueMap,
  action: TimesheetAction,
  scope: CompanyScope,
  actor?: string | null,
) {
  if (
    !parseStrictU64(row.id) ||
    parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
    parseStrictU64(getRowField(row, "companyId")) !== scope.companyId ||
    getRowField(row, "isTimerRunning") === true ||
    unwrapEntityValue(getRowField(row, "timesheetInvoiceId")) != null
  ) return false
  const state = getRowField(row, "validationStatus")
  if (action === "resubmit") {
    const logger = identityToHex(getRowField(row, "userId")).replace(/^0x/, "")
    // The logger can be omitted from the table projection. The exact review
    // and reducer both require ownership regardless of the visible columns.
    return state === "rejected" && (!actor || !/^[0-9a-f]{64}$/.test(logger) || logger === identityToHex(actor).replace(/^0x/, ""))
  }
  return state === "draft" || (state === "submitted" && action === "reject")
}

/** Preserve every selected line in order. Never silently omit a stale or denied line. */
export function reviewedTimesheets(
  action: TimesheetAction,
  rows: readonly RowValueMap[],
  reviews: readonly Review[],
  scope: CompanyScope,
) {
  if (!rows.length || rows.length !== reviews.length || (action === "resubmit" && rows.length !== 1)) return null
  const lines = []
  const ids = new Set<string>()
  for (const [index, row] of rows.entries()) {
    const review = reviews[index]
    const subjectId = String(parseStrictU64(row.id))
    if (
      !review || ids.has(subjectId) || !eligibleTimesheet(row, action, scope) ||
      review.kind !== "timesheet" || review.subjectId !== subjectId ||
      review.companyId !== String(scope.companyId) || review.organizationId !== String(scope.organizationId) ||
      review.state !== getRowField(row, "validationStatus") ||
      (review.revision !== null && !parseStrictU64(review.revision)) ||
      (review.resubmitted && !review.revision) ||
      (action === "resubmit" && (!review.canCorrect || !review.revision || !parseStrictU64(review.rejectionId)))
    ) return null
    ids.add(subjectId)
    lines.push({ subjectId, expectedSubmissionId: review.revision })
  }
  return lines
}

/** Refreshed tables may have moved or replaced the selected records. */
export function currentTimesheets(
  action: TimesheetAction,
  selected: readonly RowValueMap[],
  current: readonly RowValueMap[],
  scope: CompanyScope,
) {
  const available = scopedById(current, scope)
  return selected.every(row => {
    const next = available.get(String(parseStrictU64(row.id)))
    if (!next || !eligibleTimesheet(next, action, scope)) return false
    const before = timesheetInputs(row)
    const after = timesheetInputs(next)
    return before.date === after.date && before.unitAmount === after.unitAmount && before.taskId === after.taskId &&
      getRowField(row, "validationStatus") === getRowField(next, "validationStatus")
  })
}

export function correctionTasks(tasks: readonly RowValueMap[], row: RowValueMap, scope: CompanyScope) {
  const projectId = parseStrictU64(getRowField(row, "projectId"))
  if (!projectId) return []
  return [...scopedById(tasks, scope)].flatMap(([value, task]) =>
    parseStrictU64(getRowField(task, "projectId")) === projectId && typeof task.name === "string"
      ? [{ value, label: task.name }]
      : [],
  )
}

export function timesheetInputs(row: RowValueMap) {
  const rawHours = getRowField(row, "unitAmount")
  const hours = typeof rawHours === "string" && rawHours.trim() ? Number(rawHours) : rawHours
  return {
    unitAmount: typeof hours === "number" && Number.isFinite(hours) ? hours : undefined,
    date: operationalDay(row.date) ?? undefined,
    taskId: parseStrictU64(getRowField(row, "taskId"))?.toString(),
  }
}

/** Only allow changed business fields from the form. Employee, project, rates
 * and the exact rejected version come from trusted state. */
export function timesheetCorrection(
  review: Review,
  values: RowValueMap,
  row: RowValueMap,
  tasks: readonly { value: string }[],
) {
  if (typeof values.unitAmount !== "string" && typeof values.unitAmount !== "number") return null
  const unitAmount = Number(values.unitAmount)
  if (!Number.isFinite(unitAmount) || unitAmount <= 0 || !review.canCorrect || !review.revision || !review.rejectionId) return null
  const before = timesheetInputs(row)
  const task = values.taskId
  if (task && task !== "keep" && task !== "clear" && !tasks.some(({ value }) => value === task)) return null
  const date = typeof values.date === "string" && values.date !== before.date ? values.date : undefined
  if (date && (!before.date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || operationalDay(date) !== date)) return null
  return {
    subjectId: review.subjectId,
    expectedSubmissionId: review.revision,
    expectedRejectionId: review.rejectionId,
    unitAmount,
    ...(task && task !== "keep" ? { taskId: task === "clear" ? null : String(task) } : {}),
    ...(date ? { date } : {}),
  }
}
