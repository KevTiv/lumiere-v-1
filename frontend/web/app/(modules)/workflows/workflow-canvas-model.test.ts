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
