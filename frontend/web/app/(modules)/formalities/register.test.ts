import { test } from "node:test"
import assert from "node:assert/strict"
import { assignment, asId, matches, newDuty, type Duty } from "./register"

const owner = "ab".repeat(32)
const reviewer = "cd".repeat(32)
const assigned = assignment(owner, reviewer, owner)
const row: Duty = {
  id: "1",
  kind: "Permit",
  revision: 1,
  title: "Permit",
  owner,
  reviewer,
  createdBy: owner,
  state: "Open",
  deadlineId: null,
  hasProof: false,
  dueMicros: "604800000000",
  actionable: true,
  next: "Attach proof",
}

test("filters use inclusive cutoffs and retain outstanding review work", () => {
  assert.ok(matches(row, "Due", owner, 0))
  assert.ok(matches(row, "Due", owner, 604800000))
  assert.ok(matches(row, "Overdue", owner, 604800001))
  assert.ok(matches(row, "Awaiting proof", owner, 0))
  const review = { ...row, state: "InReview" as const, hasProof: true, actionable: false }
  assert.ok(matches(review, "Assigned to me", reviewer, 0))
  assert.ok(matches(review, "Blocked", owner, 0))
  assert.ok(!matches({ ...row, state: "Verified" }, "Overdue", owner, 604800001))
})

test("independent assignment rejects the creator, aliases and malformed people", () => {
  assert.deepEqual(assigned.owner, Array(32).fill(171))
  assert.throws(() => assignment(owner, "0x" + owner, reviewer))
  assert.throws(() => assignment(owner, reviewer, reviewer))
  assert.throws(() => assignment("bad", reviewer, owner))
})

test("tax preview pins the exact cutoff and revision and requires opt-in", () => {
  const prior = {
    id: "53",
    title: "Tax",
    due: "1900000000000123",
    updated: "1700000000000456",
    status: "Completed",
    reopen: true,
    periodWarning: null,
  }
  assert.throws(() => newDuty("Tax", "Tax", assigned, "", prior))
  const result = newDuty("Tax", "Tax", assigned, "", prior, true)
  assert.deepEqual(result.migration, { deadline_id: 53, updated_micros: 1700000000000456, reopen: true })
  assert.equal(result.action.Create.due_micros, 1900000000000123)
  assert.throws(() => newDuty("Permit", "Permit", assigned, "", prior, true))
  assert.throws(() => asId("9007199254740993"))
})

test("manual registration, permits and insurance are independent of tax sources", () => {
  for (const kind of ["Registration", "Permit", "Insurance"]) {
    const duty = newDuty(kind, "Annual renewal", assigned, "2028-02-29T14:00")
    assert.equal(duty.migration, undefined)
    assert.equal(duty.action.Create.due_micros, new Date(2028, 1, 29, 14).getTime() * 1000)
  }
})

import { guided, portable, latest, type Revision } from "./proposal"
import { asDeadline, href, openWork } from "./work"

test("portable JSON contains only the rule template and round-trips the editor and Harness", () => {
  const { configuration, bindings } = guided({
    key: "return",
    start: "2028-02-01",
    cadence: "month",
    step: 3,
    offset: 15,
    at: "17:00",
    zone: "Africa/Kigali",
    holidays: "2028-04-17",
    registration: "",
    eventDate: "",
    owner,
    reviewer,
    backup: "",
    documentId: 12,
    versionId: 24,
  })
  const exchanged = portable({ ...configuration, ...{ grants: ["admin"], bindings, approvals: ["old"] } })
  assert.deepEqual(JSON.parse(exchanged), configuration)
  assert.deepEqual(bindings.calendars?.local?.holidays, ["2028-04-17"])
  assert.equal(bindings.facts?.["registration.active"]?.[0]?.value, null)
  assert.equal(JSON.parse(exchanged).rules[0].period.step, 3)
  assert.equal(exchanged.includes(owner), false)
  assert.equal(exchanged.includes("documentId"), false)
  const head = latest(
    [
      { pack: "a", revision: 2, stage: "approved" },
      { pack: "a", revision: 3, stage: "draft" },
      { pack: "b", revision: 5, stage: "active" },
    ] as Revision[],
    "a",
  )
  assert.equal(head?.stage, "draft")
})

test("calendar, approvals, accounting, tasks and briefing agree after a reschedule and reload", () => {
  const initial = { ...row, kind: "Scheduled", state: "InReview" as const }
  const changed = { ...initial, dueMicros: "1836745200000000", revision: 2 }
  const restored: Duty = JSON.parse(JSON.stringify(changed))
  for (const item of [initial, changed, restored]) {
    const deadline = asDeadline(item)
    assert.equal(deadline.isRecurring, false)
    assert.equal(deadline.startTime.getTime(), Number(item.dueMicros) / 1000)
    assert.equal(deadline.id, "formality-1")
    assert.equal(href(item.id, 2), "/formalities?companyId=2&occurrence=1")
    const local = (zone: string) => deadline.startTime.toLocaleString("en-GB", { timeZone: zone })
    assert.notEqual(local("Africa/Kigali"), local("America/New_York"))
    for (const view of ["overview", "tasks", "accounting", "approvals"] as const) {
      const list = openWork(
        [item, { ...item, state: "Verified" }],
        view === "approvals" ? reviewer : owner,
        view,
      )
      assert.deepEqual(list, [item])
      assert.equal(asDeadline(list[0]!).startTime.toISOString(), deadline.startTime.toISOString())
    }
    assert.equal(openWork([item], owner, "approvals").length, 0)
  }
})
