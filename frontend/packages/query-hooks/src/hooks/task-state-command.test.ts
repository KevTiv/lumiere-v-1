import assert from "node:assert/strict"
import test from "node:test"

import { buildTaskStateCommand, taskStateChanges } from "./task-state-command"

test("task moves send HTTP unit variants for every board state", () => {
  for (const [tag, wire] of [
    ["Cancelled", "cancelled"],
    ["InProgress", "inProgress"],
    ["Done", "done"],
    ["Approved", "approved"],
    ["ChangesRequested", "changesRequested"],
  ]) {
    for (const state of [tag, { tag }]) {
      const { urlPath, init } = buildTaskStateCommand("42", state)
      assert.equal(urlPath, "/api/operations/erp.update_task_state")
      assert.deepEqual(JSON.parse(String(init.body)), { taskId: "42", state: { [wire]: [] } })
    }
  }
})

test("task moves retain large task IDs without losing precision", () => {
  const { init } = buildTaskStateCommand("9007199254740993", "Approved")
  assert.equal(JSON.parse(String(init.body)).taskId, "9007199254740993")
})

test("unknown or missing task states cannot be dispatched", () => {
  for (const state of [null, undefined, "approved", "Unknown", {}, { tag: "Unknown" }, { tag: "done" }, { done: [] }, { tag: "Done", other: [] }]) {
    assert.throws(() => buildTaskStateCommand(42, state), /Invalid task state/)
  }
})

test("bulk task changes require a unique live row and an exact destination before dispatch", () => {
  const id = "9007199254740993"
  const row = { id: BigInt(id), state: { changes_requested: [] } }
  const done = { id: 2n, state: { tag: "Done" } }
  assert.deepEqual(taskStateChanges([row, done], [id, 2n], "Done"), [{ taskId: id, state: "Done" }])
  assert.deepEqual(taskStateChanges([done], [2], "Done"), [])
  for (const next of [undefined, "normal", "blocked", "done", "Erledigt", { tag: "Done" }]) {
    assert.equal(taskStateChanges([row], [id], next), undefined)
  }
  for (const state of [null, "Unknown", { tag: "Done", extra: [] }, { inProgress: [1] }]) {
    assert.equal(taskStateChanges([{ ...row, state }, done], [id, 2n], "InProgress"), undefined)
  }
  assert.equal(taskStateChanges([row], [id, 2n], "Done"), undefined)
  assert.equal(taskStateChanges([row, row], [id], "Done"), undefined)
  assert.equal(taskStateChanges([row], [id, id], "Done"), undefined)
  assert.equal(taskStateChanges([row], [Number(id)], "Done"), undefined)
})
