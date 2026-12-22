import assert from "node:assert/strict"
import test from "node:test"
import { bindLeaveReview, correctionDefaults, leaveCorrection, leaveTarget } from "./leave-submission"

const row = {
  id: "9007199254740993", companyId: "2", organization_id: 1n, state: { tag: "Confirm" },
  dateFrom: "1772323200123456", date_to: { microsSinceUnixEpoch: 1772409600000000n },
  leave_type_id: "9007199254740994", numberOfDays: "1.25", notes: "private",
}
const review = { revision: "9007199254740996", state: "Confirm", resubmitted: true }

test("leave review pins the displayed request and stage and keeps dual approvals separate", () => {
  const bound = bindLeaveReview(row, "approve", 1n, 2n, review)
  assert.deepEqual(bound?.payload, { leaveId: row.id, expectedRevision: review.revision })
  assert.equal(bound?.needsReview, true)
  assert.equal(bound?.versioned, true)
  assert.deepEqual(bound?.expected, ["ValidatedOne", "Validated"])
  const dual = { ...row, state: { validated_one: [] } }
  assert.equal(bindLeaveReview(dual, "approve", 1n, 2n, review), undefined)
  const next = bindLeaveReview(dual, "approve", 1n, 2n, { ...review, state: "ValidatedOne" })
  assert.deepEqual(next?.expected, ["Validated"])
  const first = { ...review, resubmitted: false }
  assert.equal(bindLeaveReview(row, "approve", 1n, 2n, first)?.needsReview, false)
  assert.equal(bindLeaveReview({ ...row, numberOfDays: 6 }, "approve", 1n, 2n, first)?.versioned, true)
  assert.equal(bindLeaveReview(row, "approve", 1n, 2n, { ...first, revision: null })?.versioned, false)
})

test("leave action rejects stale, deleted, out-of-scope and ambiguous revisions", () => {
  for (const invalid of [{ state: "Cancelled" }, { id: 1.5 }, { companyId: 3 }, { organization_id: 2n }, { deletedAt: 1 }]) {
    assert.equal(leaveTarget({ ...row, ...invalid }, "reset", 1n, 2n), undefined)
  }
  for (const revision of [null, "0", "1.0", "18446744073709551616"]) {
    assert.equal(bindLeaveReview(row, "refuse", 1n, 2n, { ...review, revision }), undefined)
  }
  const refused = { ...row, state: "Refused" }
  assert.equal(leaveTarget(refused, "submit", 1n, 2n), undefined)
  assert.equal(leaveTarget(refused, "reset", 1n, 2n)?.state, "Refused")
  const draft = { ...row, state: "Draft" }
  const previous = { ...review, resubmitted: false, state: "Draft" }
  assert.equal(bindLeaveReview(draft, "submit", 1n, 2n, previous)?.needsReview, true)
  assert.equal(bindLeaveReview(draft, "submit", 1n, 2n, { ...previous, revision: null })?.needsReview, false)
})

test("only permitted correction fields travel and unchanged UTC dates retain exact microseconds", () => {
  const defaults = correctionDefaults(row)
  assert.deepEqual(defaults, { leaveTypeId: row.leave_type_id, dateFrom: "2026-03-01", dateTo: "2026-03-02", numberOfDays: 1.25 })
  const corrected = { ...defaults, dateTo: "2026-03-03", numberOfDays: "2.5", employeeId: "3", notes: "secret" }
  assert.deepEqual(leaveCorrection(row, corrected), {
    leaveTypeId: row.leave_type_id, dateFrom: row.dateFrom, dateTo: "1772496000000000", numberOfDays: 2.5,
  })
  for (const invalid of [{ dateFrom: "2026-02-31" }, { dateTo: "2026-02-28" }, { numberOfDays: 0 }, { numberOfDays: Infinity }, { leaveTypeId: 1.1 }]) {
    assert.equal(leaveCorrection(row, { ...defaults, ...invalid }), undefined)
  }
})
