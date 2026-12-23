import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { LeaveApprovalTimelinePanel } from "./hr-panels"
import { readFileSync } from "node:fs"
import { canCancelContract, canCancelPayslip, contractState, isPendingLeave, payslipState } from "./hr-states"
import { headcountHistory, hrDateMs, leaveInHistory } from "./hr-history"

const stamp = (date: string) => Date.parse(date) * 1000
const period = { kind: "custom", from: "2012-01-01", through: "2012-01-03" } as const
test("range wiring preserves current headcount and approval/export queues", () => {
  const source = readFileSync(new URL("./hr-client.tsx", import.meta.url), "utf8")
  assert.match(source, /useHistoryPeriod\("all"\)/)
  assert.match(source, /headcountHistory\(employees, dashboardTimeRange\)/)
  assert.match(source, /title: t\("hr\.dashboard\.requestedLeaveDays"\)/)
  assert.match(source, /const headcountLabel = t\("hr\.dashboard\.headcount"\)/)
  assert.match(source, /t\("hr\.dashboard\.unspecifiedLeaveType"\)/)
  assert.match(source, /const activeEmployees = employees\.filter\(\(e\) => e\.isActive\)/)
  assert.match(source, /const leavesToApproveRead = useCompanyReviewQueue\(\s*"leaves-to-approve", moduleCollection\(useLeavesToApprove\(orgId\)\), orgId, operatingCompanyId/)
  assert.match(source, /const pendingLeaves = canApproveLeave && leavesToApproveRead\.state\.status === "ready" \? leavesToApprove\.length : null/)
  assert.match(source, /const payslipExportQueue = payslipsToExport\.length/)
})
test("known hire and termination intervals reconstruct old headcount without invented hires", () => {
  const rows = [
    { dateHired: stamp("2011-01-01"), isActive: true },
    { dateHired: stamp("2011-01-01"), dateTerminated: stamp("2012-01-02"), isActive: false },
    { isActive: true },
    { dateHired: stamp("2011-01-01"), isActive: false },
  ]
  assert.deepEqual(headcountHistory(rows, period).map(v => v.Headcount), [2, 1, 1])
  const all = headcountHistory(rows, "all", Date.parse("2025-01-01"))
  assert.ok(all[0].month.includes("2011"))
  assert.ok(all.length <= 36)
  assert.equal(rows.filter(e => e.isActive).length, 2)
  assert.deepEqual(headcountHistory([], "all"), [])
})
test("leave date range follows request start and includes through date", () => {
  assert.equal(leaveInHistory({ dateFrom: stamp("2012-01-03T23:59:59Z") }, period), true)
  assert.equal(leaveInHistory({ dateFrom: stamp("2012-01-04") }, period), false)
  assert.equal(leaveInHistory({}, "all"), false)
})
test("decoded timestamps support preepoch employment and leave dates", () => {
  const micros = BigInt(stamp("1960-01-01"))
  assert.equal(hrDateMs({ microsSinceUnixEpoch: micros }), Date.parse("1960-01-01"))
  assert.equal(hrDateMs(micros), Date.parse("1960-01-01"))
  assert.equal(hrDateMs({ unrelated: 123 }), null)
  assert.equal(leaveInHistory({ dateFrom: { microsSinceUnixEpoch: micros } }, "all"), true)
  assert.equal(headcountHistory([
    { dateHired: { microsSinceUnixEpoch: micros }, isActive: true },
  ], { kind: "custom", from: "1960-01-01", through: "1960-01-01" })[0].Headcount, 1)
})
test("future hires do not extend all history and future-only ranges have no snapshots", () => {
  const now = Date.parse("2025-01-01T12:00:00Z")
  const rows = [
    { dateHired: stamp("2024-01-01"), isActive: true },
    { dateHired: stamp("2030-01-01"), isActive: true },
  ]
  assert.deepEqual(headcountHistory(rows, "all", now), headcountHistory(rows.slice(0, 1), "all", now))
  assert.deepEqual(headcountHistory(rows.slice(1), "all", now), [])
  assert.deepEqual(headcountHistory(rows, { kind: "custom", from: "2030-01-01", through: "2031-01-01" }, now), [])
  for (const range of ["today", "all", { kind: "custom", from: "2025-01-01", through: "2031-01-01" }] as const) {
    const values = headcountHistory(rows, range, now)
    assert.ok(values.length > 0)
    assert.equal(values.at(-1)?.Headcount, 1)
    assert.ok(values.every(v => !v.month.includes("2030")))
  }
})

test("approval timeline distinguishes eligible requests and retained cancellation history", () => {
  const timeline = (state: unknown) =>
    renderToStaticMarkup(createElement(LeaveApprovalTimelinePanel, { record: { state } }))
  for (const state of ["Validated", { tag: "Validated" }, { validated: [] }]) {
    const html = timeline(state)
    assert.match(html, /A manager can cancel approved leave/)
    assert.doesNotMatch(html, /\[object Object\]/)
  }
  assert.match(timeline({ cancelled: [] }), /original approvals are retained/)
  for (const state of ["Draft", "Confirm", { tag: "ValidatedOne" }, "Refused", "Cancelled"]) {
    assert.doesNotMatch(timeline(state), /A manager can cancel approved leave/)
  }
})

test("approval timeline presents exact current leave dates, requested duration and permitted approvers", () => {
  const identity = "ab".repeat(32)
  const html = renderToStaticMarkup(createElement(LeaveApprovalTimelinePanel, { record: {
    state: { validated_one: [] },
    dateFrom: { microsSinceUnixEpoch: stamp("2026-03-23") },
    date_to: "2026-03-30",
    number_of_days: "5.5",
    leaveTypeId: "9007199254740993",
    created_at: { __timestamp_micros_since_unix_epoch__: String(stamp("2026-03-18T12:15:00Z")) },
    managerId: { some: [74] },
    first_approver_id: { some: [{ __identity__: identity }] },
    secondApproverId: { none: [] },
    name: "Sensitive request", notes: "Medical details", employeeId: "4119", wage: 54000,
  } }))
  for (const value of ["Current request", "Mar 23, 2026", "Mar 30, 2026", "5.5", "#9007199254740993",
    "Second Approval", "Mar 18, 2026", "12:15:00 PM UTC", "#74", identity]) {
    assert.ok(html.includes(value), value)
  }
  assert.doesNotMatch(html, /Sensitive request|Medical details|4119|54000|full history|history-field-diff|\[object Object\]/)
})

test("approval timeline omits unavailable fields without estimating leave days or assuming previous values", () => {
  const html = renderToStaticMarkup(createElement(LeaveApprovalTimelinePanel, { record: {
    state: "Confirm", date_from: String(stamp("2026-03-23")), dateTo: stamp("2026-03-27"),
    createdAt: { unexpected: "private" }, leaveTypeId: { hidden: "private" },
    leaveTypeName: "private", numberOfDays: NaN, firstApproverId: { hidden: "private" },
  } }))
  assert.match(html, /Mar 23, 2026/)
  assert.match(html, /Mar 27, 2026/)
  assert.doesNotMatch(html, /Days|Leave Type|private|NaN|Invalid Date|\[object Object\]|history-field-diff/)
})

test("cancelled and deleted leave do not add to usage", () => {
  const dateFrom = stamp("2012-01-03T23:59:59Z")
  assert.equal(leaveInHistory({ dateFrom, state: "Validated" }, period), true)
  assert.equal(leaveInHistory({ dateFrom, state: { tag: "Cancelled" } }, period), false)
  assert.equal(leaveInHistory({ dateFrom, state: "Validated", deleted_at: 4n }, period), false)
})

test("HR action and submission gates share the same wire states", () => {
  assert.equal(isPendingLeave({ state: { validated_one: [] } }), true)
  assert.equal(contractState({ State: { open: [] } }), "Open")
  assert.equal(canCancelContract({ state: { tag: "New" } }), true)
  assert.equal(payslipState({ state: { tag: "Draft" } }), "Draft")
  assert.equal(canCancelPayslip({ state: { verify: [] } }), true)
  for (const state of ["Unknown", "Done", "Cancelled", "Expired", { tag: "Draft", Done: [] }, { new: [1] }, null]) {
    assert.equal(canCancelContract({ state }), false)
    assert.equal(canCancelPayslip({ state }), false)
    assert.equal(isPendingLeave({ state }), false)
  }
})
