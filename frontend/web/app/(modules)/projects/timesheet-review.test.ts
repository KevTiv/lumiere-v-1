import assert from "node:assert/strict"
import test from "node:test"
import {
  correctionTasks, currentTimesheets, eligibleTimesheet, reviewedTimesheets, timesheetCorrection, timesheetInputs,
} from "./timesheet-review"

const scope = { organizationId: 7n, companyId: 8n }
const row = {
  id: "9007199254740993", companyId: "8", organization_id: 7n, project_id: 9,
  unit_amount: "1.25", taskId: { some: "10" }, date: "1772323200123456", validation_status: "draft",
  timesheet_invoice_id: { none: [] },
}
const review = {
  subjectId: row.id, companyId: "8", organizationId: "7", kind: "timesheet", state: "draft",
  revision: "9007199254740994", resubmitted: true,
}
const rejected = { ...row, validation_status: "rejected" }
const correction = { ...review, state: "rejected", canCorrect: true, rejectionId: "9007199254740996" }

test("mixed timesheet batches preserve the reviewed revisions in order and allow unversioned originals", () => {
  const other = { ...row, id: "20" }
  const legacy = { ...review, subjectId: other.id, resubmitted: false, revision: null }
  const rows = [row, other]
  assert.deepEqual(reviewedTimesheets("validate", rows, [review, legacy], scope), [
    { subjectId: row.id, expectedSubmissionId: review.revision },
    { subjectId: other.id, expectedSubmissionId: null },
  ])
  assert.equal(reviewedTimesheets("reject", rows, [legacy, review], scope), null)
  assert.equal(reviewedTimesheets("validate", rows, [review], scope), null)
  assert.equal(reviewedTimesheets("reject", [row, row], [review, review], scope), null)
  assert.equal(reviewedTimesheets("validate", [], [], scope), null)
})

test("timesheet review blocks wrong scope, running timers, billed entries and stale decisions", () => {
  for (const invalid of [{ companyId: 9 }, { organization_id: 6 }, { isTimerRunning: true }, { timesheet_invoice_id: { some: "1" } }]) {
    assert.equal(eligibleTimesheet({ ...row, ...invalid }, "validate", scope), false)
  }
  assert.equal(eligibleTimesheet({ ...row, validation_status: "submitted" }, "reject", scope), true)
  assert.equal(eligibleTimesheet({ ...row, validation_status: "submitted" }, "validate", scope), false)
  for (const invalid of [
    { state: "rejected" }, { companyId: "9" }, { kind: "leave" }, { revision: null }, { revision: "0" },
    { revision: "18446744073709551616" }, { subjectId: "9007199254740992" },
  ]) assert.equal(reviewedTimesheets("validate", [row], [{ ...review, ...invalid }], scope), null)
  for (const invalid of [{ canCorrect: false }, { rejectionId: null }, { revision: null, resubmitted: false }]) {
    assert.equal(reviewedTimesheets("resubmit", [rejected], [{ ...correction, ...invalid }], scope), null)
  }
})

test("corrections retain unchanged UTC timestamps, sanitize totals and restrict task changes to the same project", () => {
  const choices = correctionTasks([
    { ...scope, id: 11, project_id: { some: 9 }, name: "Available" },
    { ...scope, id: 12, projectId: 9, companyId: 3, name: "Other company" },
    { ...scope, id: 13, projectId: 22, name: "Other project" },
  ], row, scope)
  assert.deepEqual(choices, [{ value: "11", label: "Available" }])
  const inputs = timesheetInputs(rejected)
  assert.deepEqual(inputs, { date: "2026-03-01", unitAmount: 1.25, taskId: "10" })
  const values = { ...inputs, unitAmount: "2.5", taskId: "keep", projectId: "55", employeeCost: 1, sellRate: 999 }
  const payload = {
    subjectId: row.id, expectedSubmissionId: review.revision, expectedRejectionId: correction.rejectionId, unitAmount: 2.5,
  }
  assert.deepEqual(timesheetCorrection(correction, values, rejected, choices), payload)
  assert.deepEqual(timesheetCorrection(correction, { ...values, taskId: "clear" }, rejected, choices), { ...payload, taskId: null })
  assert.deepEqual(timesheetCorrection(correction, { ...values, taskId: "11", date: "2026-03-02" }, rejected, choices),
    { ...payload, taskId: "11", date: "2026-03-02" })
  for (const invalid of [{ taskId: "12" }, { taskId: "13" }, { date: "2026-02-29" }, { unitAmount: 0 }, { unitAmount: Infinity }]) {
    assert.equal(timesheetCorrection(correction, { ...values, ...invalid }, rejected, choices), null)
  }
})

test("refreshes invalidate changed hours and known non-owners cannot open a correction", () => {
  assert.equal(currentTimesheets("validate", [row], [row], scope), true)
  assert.equal(currentTimesheets("validate", [row], [{ ...row, unit_amount: 2 }], scope), false)
  assert.equal(currentTimesheets("validate", [row], [row, row], scope), false)
  assert.equal(currentTimesheets("reject", [row], [], scope), false)
  const owned = { ...rejected, user_id: "a".repeat(64) }
  assert.equal(eligibleTimesheet(owned, "resubmit", scope, "0x" + "A".repeat(64)), true)
  assert.equal(eligibleTimesheet(owned, "resubmit", scope, "b".repeat(64)), false)
})
