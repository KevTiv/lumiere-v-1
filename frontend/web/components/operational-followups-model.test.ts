import assert from "node:assert/strict"
import test from "node:test"
import { contactFollowups } from "../app/(modules)/crm/contact-followups"
import { absenceCalendar } from "../app/(modules)/hr/absence-calendar"
import { reassignmentPreview, teamCapacity } from "../app/(modules)/projects/team-capacity"
import { awardNeedsOrder, proposalFollowups } from "../app/(modules)/proposals/proposal-followups"
import { billingCalendar, contractTotals } from "../app/(modules)/subscriptions/billing-calendar"
import { operationalDay, scopedById } from "./operational-followups-model"

const scope = { organizationId: 7n, companyId: 42n }
const today = "2026-12-10"
const ids = (rows: { id: string }[]) => rows.map((row) => row.id)

test("only unambiguous records with verified tenant and company scope can produce links", () => {
  const rows = [
    { ...scope, id: 1n },
    { ...scope, id: "1" },
    { ...scope, id: 2n, companyId: 12n },
    { ...scope, id: 3n, organizationId: 12n },
    { id: 4n },
    { ...scope, id: Number.MAX_SAFE_INTEGER + 2 },
    { organization_id: "7", company_id: { some: 42n }, id: "9007199254740993" },
  ]
  assert.deepEqual([...scopedById(rows, scope).keys()], ["9007199254740993"])
  assert.equal(scopedById(rows, { ...scope, companyId: 0n }).size, 0)
})

test("calendar dates use UTC and reject malformed dates, empty options and unset timestamps", () => {
  const ms = Date.parse(today)
  assert.equal(operationalDay({ some: { microsSinceUnixEpoch: BigInt(ms) * 1000n } }), today)
  assert.equal(operationalDay("2026-12-11T00:30:00+01:00"), today)
  for (const value of ["2026-02-29", { none: [] }, "yesterday", NaN, 0, undefined]) {
    assert.equal(operationalDay(value), null)
  }
})

test("award follow-up separates unlinked orders, pending approvals and approaching deadlines", () => {
  const award = { ...scope, status: { tag: "Awarded" }, createDate: today }
  const submitted = { ...scope, status: "Submitted", awardApprovedAt: null }
  const rows = [
    { ...award, id: 1n, saleOrderId: { none: [] } },
    { ...award, id: 2n, sale_order_id: { some: "7" } },
    { ...award, id: 3n },
    { ...award, id: 4n, createDate: "2025-01-02", saleOrderId: null },
    { ...submitted, id: 5n, deadline: "2026-12-24" },
    { ...submitted, id: 6n, deadline: "2026-12-25", awardApprovedAt: today },
    { ...submitted, id: 7n, deadline: "2026-12-09", status: { Review: [] } },
    { ...submitted, id: 8n, deadline: today, status: "Lost" },
  ]
  const result = proposalFollowups(rows, scope, today)
  assert.deepEqual(ids(result.orders), ["1", "4"])
  assert.deepEqual(ids(result.approvals), ["5"])
  assert.deepEqual(ids(result.deadlines), ["7", "5"])
  assert.equal(result.awards, 2)
  assert.equal(result.linked, 1)
  assert.equal(awardNeedsOrder({ ...award, saleOrderId: 12n }), false)
  assert.equal(awardNeedsOrder(award), false)
})

test("contract dates honor the 30 day window, lifecycle exclusions and currency boundaries", () => {
  const contract = {
    ...scope,
    state: { tag: "Active" },
    recurringNextDate: today,
    isActive: true,
    isTrial: false,
    closeDate: null,
    recurringTotal: 10,
    currencyId: 1n,
  }
  const records = [
    { ...contract, id: 1n, recurringNextDate: "2026-12-09", health: "at_risk" },
    { ...contract, id: 2n },
    { ...contract, id: 3n, recurringNextDate: "2027-01-08", currencyId: 2n },
    { ...contract, id: 4n, recurringNextDate: "2027-01-09" },
    { ...contract, id: 5n, closeDate: today },
    { ...contract, id: 6n, state: "Paused" },
    { ...contract, id: 7n, isTrial: true },
    { ...contract, id: 8n, isActive: false },
    { ...contract, id: 9n, closeDate: undefined },
    { ...contract, id: 10n, recurringNextDate: null },
  ]
  const currencies = new Map([
    ["1", "EUR"],
    ["2", "USD"],
  ])
  const result = billingCalendar(records, scope, currencies, today)
  assert.deepEqual(ids(result.past), ["1"])
  assert.deepEqual(ids(result.upcoming), ["2", "3"])
  assert.deepEqual(ids(result.risk), ["1"])
  assert.deepEqual(
    contractTotals(result.upcoming),
    new Map([
      ["EUR", 10],
      ["USD", 10],
    ]),
  )
  currencies.delete("2")
  assert.equal(contractTotals(billingCalendar(records, scope, currencies, today).upcoming), null)
})

test("contact history includes confirmed sales and completed activities for exactly that contact", () => {
  const contact = { ...scope, id: 13n, deletedAt: null, mergeTargetId: null }
  const activity = {
    organization_id: 7n,
    res_model: "contact",
    res_id: 13n,
    deleted_at: null,
    is_done: false,
    state: "planned",
    date_deadline: today,
  }
  const activities = [
    { ...activity, id: 1n },
    { ...activity, id: 2n, date_deadline: "2026-12-08" },
    { ...activity, id: 3n, is_done: true, state: "done", date_done: "2026-12-02" },
    { ...activity, id: 4n, res_id: 14n },
    { ...activity, id: 5n, res_model: "lead" },
    { ...activity, id: 6n, organization_id: 8n },
    { ...activity, id: 7n, deleted_at: today },
  ]
  const order = { ...scope, state: "Sale", partnerId: 13n, dateOrder: today }
  const orders = [
    { ...order, id: 1n },
    { ...order, id: 2n, companyId: 12n },
    { ...order, id: 3n, state: "Draft" },
  ]
  const result = contactFollowups(contact, scope, activities, orders, today)
  assert.ok(result)
  assert.deepEqual(ids(result.overdue), ["activity-2"])
  assert.deepEqual(ids(result.planned), ["activity-1"])
  assert.deepEqual(ids(result.history), ["order-1", "activity-3"])
  assert.equal(result.planned[0]?.href, "/crm?tab=activities&filter=id%3A1")
  assert.equal(result.history[0]?.href, "/sales/orders/1")
  assert.equal(contactFollowups({ ...contact, companyId: 12n }, scope, activities, orders, today), null)
  assert.equal(contactFollowups({ ...contact, mergeTargetId: 8n }, scope, activities, orders, today), null)
  assert.equal(contactFollowups({ ...contact, deletedAt: today }, scope, activities, orders, today), null)
})

const employees = [
  { ...scope, id: 4n, name: "Riley" },
  { ...scope, id: 5n, companyId: 12n },
]

test("leave calendar limits approved dates to visible employees without exposing private reasons", () => {
  const leave = {
    ...scope,
    employeeId: 4n,
    state: { tag: "Validated" },
    deletedAt: null,
    reason: "private",
    dateFrom: "2026-12-01",
    dateTo: today,
  }
  const result = absenceCalendar(
    [
      { ...leave, id: 1n },
      { ...leave, id: 2n, dateFrom: "2026-12-24", dateTo: "2026-12-31" },
      { ...leave, id: 3n, dateTo: "2026-12-09" },
      { ...leave, id: 4n, employeeId: 5n },
      { ...leave, id: 5n, state: "Draft" },
      { ...leave, id: 6n, dateFrom: "2026-12-11" },
    ],
    employees,
    scope,
    today,
  )
  assert.deepEqual(result.current, [{ id: "1", employee: "Riley", from: "2026-12-01", to: today }])
  assert.deepEqual(ids(result.upcoming), ["2"])
})

test("capacity uses the server balance and links each overlapping authorised booking once", () => {
  const resource = { ...scope, employeeId: 4n, resourceId: 14n }
  const snapshot = { ...resource, periodStart: "2026-12-01", periodEnd: "2026-12-31" }
  const allocation = { ...resource, active: true, projectId: 7n, dateFrom: today, dateTo: today }
  const sources = {
    employees,
    projects: [{ ...scope, id: 7n, name: "Review" }],
    snapshots: [
      { ...snapshot, id: 1n, remainingHours: -4 },
      { ...snapshot, id: 2n, remainingHours: 0 },
      { ...snapshot, id: 3n, remainingHours: 2 },
      { ...snapshot, id: 4n, remainingHours: NaN },
      { ...snapshot, id: 5n, remainingHours: -22, employeeId: 5n },
    ],
    allocations: [
      { ...allocation, id: 1n },
      { ...allocation, id: 2n, active: false },
      { ...allocation, id: 3n, dateFrom: "2027-01-01", dateTo: "2027-01-03" },
      { ...allocation, id: 4n, projectId: 9n },
      { ...allocation, id: 5n, companyId: 12n },
      { ...allocation, id: 6n, dateFrom: "2026-12-31T12:00:00Z", dateTo: "2027-01-03" },
    ],
  }
  const result = teamCapacity(sources, scope)
  assert.deepEqual(ids(result.overloaded), ["1"])
  assert.deepEqual(ids(result.booked), ["2"])
  assert.deepEqual(ids(result.available), ["3"])
  assert.deepEqual(ids(result.overloaded[0]!.bookings), ["1"])
  assert.equal(result.overloaded[0]?.remaining, -4)
  assert.deepEqual(teamCapacity({ ...sources, projects: [] }, scope).overloaded[0]?.bookings, [])
})

test("capacity preview only reallocates outstanding work against a verified matching calendar", () => {
  const source = {
    ...scope,
    id: 1n,
    employeeId: 4n,
    resourceId: 14n,
    calendarId: 9n,
    periodStart: "2026-12-01",
    periodEnd: "2026-12-31",
    availableHours: 40,
    leaveHours: 8,
    allocatedHours: 30,
    actualHours: 6,
    remainingHours: -4,
  }
  const target = {
    ...source,
    id: 2n,
    employeeId: 8n,
    resourceId: 18n,
    allocatedHours: 16,
    remainingHours: 10,
  }
  const preview = (change: Record<string, unknown> = {}, duplicate = false, original = source) => {
    const work = teamCapacity(
      {
        employees: [...employees, { ...scope, id: 8n, name: "Alex" }],
        projects: [{ ...scope, id: 7n, name: "Review" }],
        allocations: [
          { ...scope, id: 3n, employeeId: 4n, projectId: 7n, active: true, dateFrom: today, dateTo: today },
        ],
        snapshots: [original, { ...target, ...change }, ...(duplicate ? [{ ...target, id: 3n }] : [])],
      },
      scope,
    )
    return reassignmentPreview(work.overloaded[0]!, work)
  }
  assert.deepEqual(preview(), { employee: "Alex", hours: 4, remaining: 6 })
  for (const change of [
    { companyId: 12n },
    { calendarId: 8n },
    { periodEnd: "2026-12-30" },
    { resourceId: 14n },
    { leaveHours: null },
    { allocatedHours: 17 },
    { allocatedHours: 24, remainingHours: 2 },
  ])
    assert.equal(preview(change), null)
  assert.equal(preview({}, true), null)
  assert.equal(preview({}, false, { ...source, actualHours: 34, allocatedHours: 2 }), null)
})
