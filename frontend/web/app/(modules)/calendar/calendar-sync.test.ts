import assert from "node:assert/strict"
import test from "node:test"
import { calendarSyncScope, planCalendarSync, resolveConflict, syncStatus, syncWindow, type Binding, type Snapshot } from "./calendar-sync"

const actor = "ab".repeat(32)
const window = syncWindow(new Date("2027-01-01T10:00:00Z"))
const first = { start: "2027-01-02T08:00:00Z", stop: "2027-01-02T09:00:00Z" }
const second = { start: "2027-01-02T09:00:00Z", stop: "2027-01-02T10:00:00Z" }
const third = { start: "2027-01-02T11:00:00Z", stop: "2027-01-02T12:00:00Z" }
const block = {
  id: "9007199254740993", description: "lumiere:activity-block:v1:27", userId: actor, privacy: "private",
  name: "Sensitive activity", recurrency: false, allday: false, showAs: "busy", state: "confirmed", ...first,
}
const binding: Binding = { localId: block.id, baseline: first, remote: first, version: "v1", lastVersion: "v1" }
const snapshot: Snapshot = { provider: "google", bindings: [binding], busy: [first] }

test("only exact company, organization and actor scope qualifies for a connection", () => {
  assert.deepEqual(calendarSyncScope(12n, 9, "0x" + actor), { actor, companyId: "9", organizationId: "12" })
  assert.equal(calendarSyncScope(12n, null, actor), null)
  assert.equal(calendarSyncScope(12n, 7, "unknown"), null)
})

test("background permissions require explicit server acknowledgement for this provider", async t => {
  const scope = calendarSyncScope(12n, 9, actor)!
  const legacy = { connected: true, provider: "google", enabled: true }
  const response = t.mock.method(globalThis, "fetch", async () => Response.json(legacy))
  assert.deepEqual(await syncStatus(scope), legacy)
  await assert.rejects(syncStatus(scope, undefined, { provider: "google", action: "backgroundon" }))
  await assert.rejects(syncStatus(scope, undefined, { provider: "google", action: "backgroundoff" }))
  response.mock.mockImplementation(async () => Response.json({ ...legacy, backgroundAvailable: true, background: true }))
  await assert.rejects(syncStatus(scope, undefined, { provider: "microsoft", action: "backgroundon" }))
  await assert.rejects(syncStatus(scope, undefined, { provider: "google", action: "backgroundoff" }))
})

test("calendar status rejects inconsistent worker results", async t => {
  const scope = calendarSyncScope(12n, 9, actor)!
  const status = { connected: true, provider: "google", enabled: true, background: true, backgroundAvailable: true }
  const response = t.mock.method(globalThis, "fetch")
  for (const patch of [
    { enabled: false }, { background: "false" }, { backgroundAvailable: 1 },
    { lastRun: "yesterday" }, { outcome: "unchecked" },
  ]) {
    response.mock.mockImplementation(async () => Response.json({ ...status, ...patch }))
    await assert.rejects(syncStatus(scope), /Invalid calendar status/)
  }
})

test("publishes only upcoming owned private busy activity blocks without sending descriptive fields", () => {
  const view = { ...snapshot, bindings: [], busy: [] }
  const plan = planCalendarSync([block], actor, view, window)
  assert.deepEqual(plan.map(step => [step.action, step.localId, step.version]), [["push", block.id, null]])
  assert.doesNotMatch(JSON.stringify(plan), /Sensitive|activity-block/)
  for (const patch of [
    { description: "meeting" }, { privacy: "public" }, { userId: "cd".repeat(32) }, { showAs: "free" },
    { state: "cancelled" }, { recurrency: true }, { allday: true }, { start: "2026-12-29T08:00:00Z" },
    { stop: "2027-03-02T08:00:00Z" }, { start: "2027-01-02T08:00:00.500Z" },
    { start: "2027-01-02T08:00:00.000001Z" },
  ]) assert.deepEqual(planCalendarSync([{ ...block, ...patch }], actor, view, window), [])
  assert.equal(planCalendarSync([block], actor, { ...view, busy: [first] }, window)[0]?.reason, "occupied")
})

test("one-sided moves and cancellations flow in the correct direction, including retry after a failed acknowledgement", () => {
  const local = (changes: Partial<typeof block>, remote: Partial<Binding> = {}) =>
    planCalendarSync([{ ...block, ...changes }], actor, { ...snapshot, bindings: [{ ...binding, ...remote }] }, window)
  assert.deepEqual(local({}), [])
  assert.equal(local(second)[0]?.action, "push")
  assert.equal(local({ state: "cancelled" })[0]?.action, "remove")
  assert.equal(local({}, { remote: second, version: "v2" })[0]?.action, "receive")
  assert.equal(local({}, { remote: null, version: null })[0]?.action, "receive")
  assert.equal(local(second, { remote: second, version: "v2" })[0]?.action, "accept")
  assert.equal(local({ state: "cancelled" }, { remote: null, version: null })[0]?.action, "accept")
  assert.equal(planCalendarSync([], actor, snapshot, window)[0]?.reason, "unavailable")
  assert.equal(local({ privacy: "public" })[0]?.reason, "unavailable")
})

test("conflicting changes require review against the same source and version, and cannot resurrect cancelled time", () => {
  const plan = planCalendarSync([{ ...block, ...second }], actor,
    { ...snapshot, bindings: [{ ...binding, remote: third, version: "v2" }] }, window)
  const step = plan[0]!
  assert.equal(step.reason, "both")
  assert.equal(resolveConflict(plan, { step, use: "local" }).action, "push")
  assert.equal(resolveConflict(plan, { step, use: "remote" }).action, "receive")
  const merged = resolveConflict(plan, { step, use: "merge" })
  assert.equal(merged.action, "merge")
  assert.deepEqual(merged.merged, {
    start: "2027-01-02T09:00:00.000Z",
    stop: "2027-01-02T12:00:00.000Z",
  })
  assert.throws(() => resolveConflict([{ ...step, version: "v3" }], { step, use: "remote" }))
  assert.throws(() => resolveConflict(plan, { step, use: "merge", merged: first }), /changed since review/)
  for (const patch of [{ local: first }, { remote: first }, { activityId: "31" }, { version: "v3" }]) {
    assert.throws(() => resolveConflict([{ ...step, ...patch }], { step, use: "merge", merged: merged.merged }))
  }
  const duplicate = planCalendarSync([block, { ...block, ...second }], actor,
    { ...snapshot, bindings: [{ ...binding, remote: third, version: "v2" }] }, window)
  assert.equal(duplicate[0]?.reason, "unavailable")
  assert.throws(() => resolveConflict(duplicate, { step, use: "merge" }))
  const cancelled = { ...step, local: null }
  assert.throws(() => resolveConflict([cancelled], { step: cancelled, use: "remote" }))
  assert.equal(resolveConflict([cancelled], { step: cancelled, use: "local" }).action, "remove")
  const gone = { ...step, remote: null, version: null }
  assert.throws(() => resolveConflict([gone], { step: gone, use: "local" }))
})

test("an incoming move into local busy time is held and incomplete remote results never cancel a reservation", () => {
  const remote = { ...binding, remote: second, version: "v2" }
  const other = { ...second, id: "45", userId: actor, name: "Review" }
  assert.equal(planCalendarSync([block, other], actor, { ...snapshot, bindings: [remote] }, window)[0]?.reason, "occupied")
  assert.throws(() => planCalendarSync([block], actor, { ...snapshot, bindings: [{ ...binding, remote: null }] }, window))
  assert.throws(() => planCalendarSync([block], actor, { ...snapshot, bindings: [binding, binding] }, window))
})
