import assert from "node:assert/strict"
import test from "node:test"
import { matchingActions, reviewIntent } from "./reviewed-action-intent"
import { canReview, moduleActions } from "./reviewed-module-actions"

const warehouse = moduleActions.filter(action =>
  canReview(action, ["warehouse", "sales"], key => key === "warehouse_task"))

test("every registered label resolves to a unique review without executable data", () => {
  for (const { label } of moduleActions) {
    const expected = { label, filter: "", record: "18446744073709551615" }
    for (const prefix of ["", "/review "]) {
      const result = reviewIntent(prefix + label.toUpperCase().replaceAll(" ", "   ") + " #18446744073709551615", moduleActions)
      assert.deepEqual(result?.request, expected, label)
    }
  }
})

test("search only returns visible choices and clears any ambiguous record", () => {
  assert.deepEqual(matchingActions(warehouse, "task start").map(a => a.label), ["Start warehouse task"])
  assert.deepEqual(reviewIntent("/review warehouse #21", warehouse)?.request,
    { label: "", filter: "warehouse", record: "" })
  assert.equal(reviewIntent("/review confirm sales order #21", warehouse)?.request, undefined)
  assert.equal(reviewIntent("Confirm sales order #21", warehouse), undefined)
  assert.equal(reviewIntent("/review", [])?.request, undefined)
  assert.equal(reviewIntent("/review erp.update_warehouse_task_status #1", warehouse)?.request, undefined)
  assert.equal(reviewIntent("Start warehouse task #21", [...warehouse, ...warehouse]), undefined)
})

test("commands cannot carry confirmation, instructions or malformed IDs", () => {
  for (const invalid of ["0", "", "-2", "1.5", "1e2", "18446744073709551616", "2 #3", "21 and confirm", "2\nconfirmed"]) {
    assert.equal(reviewIntent("/review Start warehouse task #" + invalid, warehouse)?.request, undefined)
  }
  for (const message of ["Can you Start warehouse task #21", "Start warehouse task", "/reviews task", "Last time I wrote /review task"]) {
    assert.equal(reviewIntent(message, warehouse), undefined)
  }
})
