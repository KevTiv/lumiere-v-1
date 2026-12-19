import assert from "node:assert/strict"
import test from "node:test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { activityBlockParams, blockActivityId, blockRange, busyRanges, overlapsBusyTime, ownedBlocks, plannableActivities, suggestStarts } from "./activity-block"

const me = "a".repeat(64)
const colleague = "b".repeat(64)
const id = "9007199254740993"
const day = "2026-03-15"
const zone = "Africa/Kigali"
const morning = blockRange(day, "08:00", 30, zone)!
const event = { id: "14", ...morning, userId: { some: { __identity__: "0x" + me } }, description: { some: "lumiere:activity-block:v1:" + id } }

test("only open activities assigned to me or unassigned and mine can be planned", () => {
  const rows = [
    { id: "1", userId: colleague, assigned_to: { some: me } },
    { id: "2", userId: me, assignedTo: colleague },
    { id: "3", user_id: me, isDone: true },
    { id: "4", userId: me, deleted_at: { some: 123000000n } },
    { id: "5", assignedTo: me, state: "cancelled" },
    { id, userId: me },
  ]
  assert.deepEqual(plannableActivities(rows, me).map(row => row.id), ["1", id])
  assert.deepEqual(plannableActivities(rows, ""), [])
})

test("private blocks carry only a strict reference and owner over the existing reducer wire format", () => {
  const params = activityBlockParams(id, me, morning)
  assert.ok(params)
  assert.equal(params.privacy, "private")
  assert.equal(params.showAs, "busy")
  assert.equal(params.name, "Work review")
  assert.deepEqual(params.partnerIds, [])
  const wire = stdbParamsToJson(params, "CreateCalendarEventParams")
  assert.deepEqual(wire.user_id, event.userId)
  assert.deepEqual(wire.description, event.description)
  assert.equal(blockActivityId(wire), id)
  assert.equal(activityBlockParams(id, "bad", morning), null)
  for (const suffix of ["0", "012", "1.5", "2\n", "99999999999999999999", "2 more"]) {
    assert.equal(blockActivityId({ description: "lumiere:activity-block:v1:" + suffix }), undefined)
  }
  assert.deepEqual(ownedBlocks([event, { ...event, state: "cancelled" }, { ...event, userId: colleague }], me, id), [event])
})

test("availability is conservative for hidden owners, excludes peers and releases the moving event only", () => {
  const busy = busyRanges([
    event, { ...morning, userId: colleague }, { ...morning, user_id: null },
    { ...morning, show_as: "free" }, { ...morning, state: "cancelled" },
  ], me)
  assert.deepEqual(busy, [morning])
  assert.deepEqual(busyRanges([event], me, "14"), [])
  assert.deepEqual(busyRanges([event, morning], me, "14"), [morning])
  assert.equal(busyRanges([{ start: "invalid" }], me), null)
  assert.equal(overlapsBusyTime(blockRange(day, "08:29", 15, zone)!, busy!), true)
  assert.equal(overlapsBusyTime(blockRange(day, "08:30", 15, zone)!, busy!), false)
})

test("suggestions honor local hours, busy ranges, current time and DST gaps", () => {
  assert.deepEqual(suggestStarts(day, 30, zone, [morning], new Date("2026-03-15T06:02:06Z")), ["08:30", "09:00", "09:30"])
  assert.deepEqual(suggestStarts(day, 30, zone, [], new Date("2026-03-15T14:30:01Z")), [])
  assert.deepEqual(suggestStarts(day, 30, zone, [blockRange(day, "00:00", 1440, zone)!], new Date("2026-03-14T08:00:00Z")), [])
  assert.equal(blockRange("2026-03-08", "02:30", 30, "America/New_York"), null)
  assert.equal(blockRange(day, "08:00", 0, zone), null)
  assert.equal(morning.start.toISOString(), "2026-03-15T06:00:00.000Z")
})
