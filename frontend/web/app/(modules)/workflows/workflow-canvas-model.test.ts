import assert from "node:assert/strict"
import test from "node:test"
import { canvasGraph, reconnectSteps } from "./workflow-canvas-model"
import { changeTrigger, makeStep, newDraft, type Draft } from "./workflow-design"

const approval = makeStep("Approval", "review")
const check = makeStep("Task", "check")
const delay = makeStep("Delay", "wait")
const ordered = [approval, check, delay]

test("connecting a success port preserves all steps and moves the requested destination", () => {
  assert.deepEqual(reconnectSteps(ordered, "start", "next", "wait"), [delay, approval, check])
  assert.deepEqual(reconnectSteps(ordered, "review", "next", "wait"), [approval, delay, check])
  assert.deepEqual(reconnectSteps(ordered, "wait", "next", "review"), [check, delay, approval])
  assert.deepEqual(reconnectSteps(ordered, "check", "next", "end"), [approval, delay, check])
  assert.equal(reconnectSteps(ordered, "start", "next", "end"), null)
  assert.equal(reconnectSteps(ordered, "wait", "next", "wait"), null)
})

test("rejection ports require forward destinations and stay bound after reconnect", () => {
  const routed = reconnectSteps(ordered, "review", "reject", "wait")
  assert.deepEqual(routed, [{ ...approval, reject_to: "wait" }, check, delay])
  assert.equal(reconnectSteps(routed, "start", "next", "wait"), null)
  assert.equal(reconnectSteps(routed, "review", "next", "end"), null)
  assert.equal(reconnectSteps(routed, "review", "reject", "start"), null)
  assert.equal(reconnectSteps(routed, "check", "reject", "end"), null)
  assert.equal(reconnectSteps(routed, "review", "reject", "missing"), null)
  assert.deepEqual(reconnectSteps(routed, "review", "reject", "end"), ordered)
})

test("the purchase gate shows rejection, approval and direct confirmation on distinct ports", () => {
  const draft: Draft = newDraft()
  Object.assign(draft, changeTrigger(draft, "purchase_gate", { id: "1", code: "USD", scale: 2 }))
  const { links, cards } = canvasGraph(draft, [], {}, 2)
  assert.deepEqual(cards.map(c => c.id).sort(), ["condition", "confirm", "end", "review", "start"])
  assert.deepEqual(links.map(l => [l.source, l.port, l.target]), [
    ["start", "next", "condition"],
    ["condition", "next", "review"],
    ["condition", "bypass", "confirm"],
    ["confirm", "next", "end"],
    ["review", "next", "confirm"],
    ["review", "reject", "end"],
  ])
})

test("automatic positioning leaves space for a pinned step after inserting another step", () => {
  const draft = newDraft()
  const original = canvasGraph(draft, [], {}, 2)
  const position = original.cards.find(c => c.id === "review")!.position
  const arranged = canvasGraph({ ...draft, steps: [delay, approval] }, [], { review: position }, 2)
  assert.deepEqual(arranged.cards.find(c => c.id === "review")?.position, position)
  assert.notDeepEqual(arranged.cards.find(c => c.id === "wait")?.position, position)
})

test("conditions route yes to the next step and no to an editable forward destination", () => {
  const test = { ...makeStep("Condition", "if"), condition_value: "Purchase" }
  const steps = reconnectSteps([test, approval, check], "if", "reject", "check")!
  assert.equal(steps[0].reject_to, "check")
  assert.equal(reconnectSteps(steps, "start", "next", "check"), null)
  const graph = canvasGraph({ ...newDraft(), record_event: true, steps }, [], {}, 2)
  assert.equal(graph.cards[0].title, "Purchase order confirmed")
  assert.equal(graph.cards[1].detail, "Status equals Confirmed")
  assert.deepEqual(graph.links.filter(l => l.source === "if"), [
    { source: "if", port: "next", target: "review" },
    { source: "if", port: "reject", target: "check" },
  ])
})

test("amount conditions use currency scale and task cards surface all required roles", () => {
  const test = {
    ...makeStep("Condition", "if"), condition_field: "amount_total", condition_op: "gt",
    condition_value: "100000", condition_currency: "JPY",
  }
  const parallel = { ...check, role_id: 1, parallel_role_ids: [2], escalate_after_minutes: 60, escalation_role_id: 3 }
  const dispatch = { ...makeStep("External", "notify"), mapped_fields: ["state", "amount_total"] }
  const roles = [{ id: "1", name: "Buyers" }, { id: "2", name: "Sales" }]
  const graph = canvasGraph({ ...newDraft(), steps: [test, parallel, dispatch] }, roles, {}, 2,
    [{ id: "4", code: "JPY", scale: 0 }])
  assert.equal(graph.cards[1].detail, "Amount greater than JPY 100000")
  assert.deepEqual(graph.cards[2].parallel, ["Buyers", "Sales"])
  assert.equal(graph.cards[2].detail, "2 roles in parallel · Escalate in 60 min")
  assert.equal(graph.cards[3].detail, "Record reference + status + amount")
})
