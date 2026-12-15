import { test } from "node:test"
import assert from "node:assert/strict"
import {
  amountMinor, amountText, changeTrigger, designCommand, issue, makeStep, matchesSavedDesign, needsApproval,
  newDraft, nextRuns, previewNext, readDesign, triggerOf, type Draft,
} from "./workflow-design"

test("UTC cron preview starts strictly after now, including a weekend rollover", () => {
  const now = new Date("2026-03-06T09:00:00Z")
  assert.deepEqual(nextRuns("0 9 * * 1-5", now).map(d => d.toISOString()), [
    "2026-03-09T09:00:00.000Z", "2026-03-10T09:00:00.000Z", "2026-03-11T09:00:00.000Z",
  ])
  assert.equal(nextRuns("*/15 8,9 * * 1-5", now)[0]?.getUTCMinutes(), 15)
  assert.equal(nextRuns("0 9 8 * 1", now)[0]?.getUTCDate(), 8)
  for (const cron of ["", "60 * * * *", "*/0 * * * *", "1/2 0 * * *", "0 0 31 2 *", "0 0 * * 7", "0 0 * * 4-2"]) {
    assert.deepEqual(nextRuns(cron, now), [])
  }
})

test("routing follows stable steps and blocks backwards or missing rejection paths", () => {
  const review = { ...makeStep("Approval", "review"), role_id: 7, reject_to: "follow" }
  const wait = makeStep("Delay", "wait")
  const follow = { ...makeStep("Task", "follow"), role_id: 8 }
  const draft = { ...newDraft(), name: "Order review", steps: [review, wait, follow] }
  assert.equal(issue(draft), null)
  assert.equal(previewNext(draft.steps, 0, true), 2)
  assert.equal(previewNext(draft.steps, 0, false), 1)
  assert.match(issue({ ...draft, steps: [follow, review] })!, /later rejection/)
  assert.match(issue({ ...draft, steps: [review] })!, /later rejection/)
  assert.match(issue({ ...draft, steps: [{ ...wait, delay_minutes: 0 }] })!, /delay/)
})

test("a draft produces one scope- and revision-bound operation with explicit SATS sums", () => {
  const draft = { ...newDraft(), name: " Order review ", steps: [{ ...makeStep("Approval", "review"), role_id: 7 }] }
  const create = designCommand(42, draft)
  assert.equal(create.workflowVersionId, null)
  assert.equal(create.params.workflow_key, "order_review")
  assert.deepEqual(create.params.design.schedule, { none: [] })
  assert.deepEqual(create.params.design.steps[0]?.kind, { approval: [] })
  const schedule = { cron: "*/15 * * * *", subject_id: 5, timezone: "UTC" }
  const edit = designCommand(42, { ...draft, schedule, versionId: 88, revision: 3 })
  assert.equal(edit.companyId, 42)
  assert.equal(edit.workflowVersionId, 88)
  assert.equal(edit.expectedRevision, 3)
  assert.deepEqual(edit.params.design.schedule, { some: schedule })
  assert.throws(() => designCommand(0, draft))
  assert.throws(() => designCommand(42, { ...draft, schedule: { ...schedule, subject_id: 0 } }))
  assert.equal(readDesign("unrelated metadata"), null)
  assert.deepEqual(readDesign(JSON.stringify({ automation_v1: { steps: draft.steps, schedule } })), {
    steps: draft.steps, schedule, purchase_gate: null, sales_shortage: false, layout: [],
  })
})

test("purchase thresholds preserve minor units and handle currency mismatches conservatively", () => {
  assert.equal(amountMinor("0.29", 2), 29)
  assert.equal(amountMinor("90071992547409.91", 2), Number.MAX_SAFE_INTEGER)
  assert.equal(amountMinor("90071992547409.92", 2), -1)
  assert.equal(amountMinor("0.001", 3), 1)
  assert.equal(amountText(1, 3), "0.001")
  assert.equal(amountMinor("750", 0), 750)
  assert.equal(amountText(750, 0), "750")
  for (const invalid of ["", "10.1", "1e2", "0x100", "-50", "1,000"]) assert.equal(amountMinor(invalid, 0), -1)
  const gate = { amount_minor: 500000, currency: "USD" }
  assert.equal(needsApproval(gate, 500000, "USD"), false)
  assert.equal(needsApproval(gate, 500001, "USD"), true)
  assert.equal(needsApproval(gate, 1, "EUR"), true)
})

test("purchase confirmation mode keeps a single approval and persists the visible node positions", () => {
  const base = newDraft()
  const gate = { amount_minor: 500000, currency: "USD" }
  const draft: Draft = {
    ...base, ...changeTrigger(base, "purchase_gate"), purchase_gate: gate,
    name: "Purchase approval",
    steps: [{ ...makeStep("Approval", "review"), role_id: 8 }],
    layout: [{ key: "confirm", x: 42.6, y: -3.4 }, { key: "deleted", x: 0, y: 1 }],
  }
  const { design } = designCommand(7, draft).params
  assert.deepEqual(design.purchase_gate, { some: gate })
  assert.deepEqual(design.layout, [{ key: "confirm", x: 43, y: -3 }])
  assert.equal(design.sales_shortage, false)
  assert.equal(triggerOf(draft), "purchase_gate")
  assert.match(issue({ ...draft, schedule: { cron: "* * * * *", subject_id: 3, timezone: "UTC" } })!, /one approval/)
  assert.match(issue({ ...draft, model: "sale_order" })!, /one approval/)
  assert.match(issue({ ...draft, purchase_gate: { ...gate, amount_minor: -10 } })!, /order threshold/)
  assert.match(issue({ ...draft, purchase_gate: { ...gate, currency: "abc" } })!, /threshold currency/)
})

test("the live invoice selection must be explicit and is scoped to accounting documents", () => {
  const base: Draft = { ...newDraft(), model: "account_move", name: "Overdue reviews", steps: [{ ...makeStep("Task", "follow"), role_id: 4 }] }
  const draft = { ...base, ...changeTrigger(base, "schedule") }
  assert.match(issue(draft)!, /Select the record/)
  const schedule = { cron: "0 8 * * 1-5", subject_id: 0, timezone: "UTC" }
  assert.deepEqual(designCommand(7, { ...draft, schedule }).params.design.schedule, { some: schedule })
  assert.deepEqual(readDesign({ automation_v1: { ...draft, schedule } })?.schedule, schedule)
  assert.match(issue({ ...draft, schedule, model: "sale_order" })!, /Select the record/)
})

test("sales stock follow-up creates a single task and clears scheduled settings", () => {
  const base = { ...newDraft(), name: "Follow-up", schedule: { cron: "0 * * * *", subject_id: 1, timezone: "UTC" } }
  const draft = { ...base, ...changeTrigger(base, "sales_shortage") }
  draft.steps[0]!.role_id = 4
  const command = designCommand(1, draft)
  assert.equal(command.params.model, "sale_order")
  assert.equal(command.params.design.sales_shortage, true)
  assert.deepEqual(command.params.design.steps[0]?.kind, { task: [] })
  assert.deepEqual(command.params.design.schedule, { none: [] })
  assert.deepEqual(command.params.design.purchase_gate, { none: [] })
  assert.match(issue({ ...draft, steps: [...draft.steps, makeStep("Delay", "wait")] })!, /one sales/)
  assert.equal(triggerOf({ ...draft, ...changeTrigger(draft, "manual") }), "manual")
})

test("readback proves the submitted routing, roles, schedule and layout before offering publish", () => {
  const draft: Draft = {
    ...newDraft(), name: "Review accounting", model: "account_move",
    schedule: { cron: " 0 8 * * 1-5 ", subject_id: 0, timezone: "UTC" },
    steps: [{ ...makeStep("Approval", "review"), role_id: 9, name: " Review " }],
    layout: [{ key: "review", x: 0.1, y: -3.2 }],
  }
  const saved = {
    ...draft, schedule: { cron: "0 8 * * 1-5", subject_id: 0, timezone: "UTC" },
    layout: [{ key: "review", x: 0, y: -3 }],
    steps: [{ ...draft.steps[0]!, name: "Review" }],
  }
  assert.equal(matchesSavedDesign(draft, { automation_v1: saved }), true)
  for (const change of [
    { schedule: null }, { layout: [] }, { sales_shortage: true }, { steps: [] },
    { steps: [{ ...saved.steps[0]!, role_id: 12 }] }, { steps: [{ ...saved.steps[0]!, reject_to: "other" }] },
  ]) assert.equal(matchesSavedDesign(draft, { automation_v1: { ...saved, ...change } }), false)
})

test("schedule previews use the selected local weekday and support fractional offsets", () => {
  const now = new Date("2026-03-08T23:59:18Z")
  assert.equal(nextRuns("0 9 * * 1-5", now, "Asia/Kathmandu")[0]?.toISOString(), "2026-03-09T03:15:00.000Z")
  assert.equal(nextRuns("0 1 * * 2", now, "Pacific/Auckland")[0]?.toISOString(), "2026-03-09T12:00:00.000Z")
  assert.deepEqual(nextRuns("0 9 * * 1-5", now, "Not/AZone"), [])
  assert.deepEqual(nextRuns("0 9 * * 1-5", now, "+13:00"), [])
})

test("spring gaps skip nonexistent local times, including half-hour daylight changes", () => {
  assert.deepEqual(nextRuns("30 2 * * *", new Date("2026-03-07T08:00:00Z"), "America/New_York").map(d => d.toISOString()), [
    "2026-03-09T06:30:00.000Z", "2026-03-10T06:30:00.000Z", "2026-03-11T06:30:00.000Z",
  ])
  assert.equal(nextRuns("15 2 * * *", new Date("2026-10-03T13:00:00Z"), "Australia/Lord_Howe")[0]?.toISOString(),
    "2026-10-04T15:15:00.000Z")
})

test("autumn repeated minutes resolve to their first instant even when previewing during the second occurrence", () => {
  const zone = "America/New_York"
  const cron = "30 1 * * *"
  assert.equal(nextRuns(cron, new Date("2026-11-01T04:00:00Z"), zone)[0]?.toISOString(), "2026-11-01T05:30:00.000Z")
  assert.equal(nextRuns(cron, new Date("2026-11-01T06:05:00Z"), zone)[0]?.toISOString(), "2026-11-02T06:30:00.000Z")
  assert.equal(nextRuns("* * * * *", new Date("2026-11-01T05:59:23Z"), zone)[0]?.toISOString(), "2026-11-01T07:00:00.000Z")
})

test("timezone survives save and readback, with UTC for legacy schedules", () => {
  const base = { ...newDraft(), name: "Review", steps: [{ ...makeStep("Approval", "review"), role_id: 7 }] }
  const old = { ...base, schedule: { cron: "15 9 * * *", subject_id: 2 } }
  assert.equal(readDesign({ automation_v1: old })?.schedule?.timezone, "UTC")
  const draft = { ...base, schedule: { ...old.schedule, timezone: "Europe/Berlin" } }
  assert.deepEqual(designCommand(1, draft).params.design.schedule, { some: draft.schedule })
  assert.equal(matchesSavedDesign(draft, { automation_v1: old }), false)
  assert.equal(matchesSavedDesign(draft, { automation_v1: draft }), true)
})
