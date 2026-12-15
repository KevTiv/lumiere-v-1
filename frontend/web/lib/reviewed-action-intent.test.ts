import assert from "node:assert/strict"
import test from "node:test"
import { matchingActions, reviewIntent } from "./reviewed-action-intent"
import { canReview, moduleActions, reviewedActionsFor, inspectModuleRecord, runModuleStep } from "./reviewed-module-actions"

const warehouse = moduleActions.filter(action =>
  canReview(action, ["warehouse", "sales"], key => key === "warehouse_task"))

const agreement = {
  partnerId: 7, productId: 11, warehouseId: 3, createDate: "2026-03-01", writeDate: "2026-03-02",
}
const reviewedCommands = [
  {
    label: "Resolve inventory exception", module: "inventory",
    grants: ["stock_quant:read", "stock_quant:update"],
    row: { state: "open", summary: "Short ATP", dedupeKey: "short_atp:8", exceptionType: "short_atp",
      quantId: 8, detectedAt: "2026-03-02", resolvedAt: null },
    stale: { quantId: 9, dedupeKey: "short_atp:9" },
  },
  {
    label: "Activate consignment agreement", module: "distributor",
    grants: ["purchase_order:read", "purchase_order:write", "consignment_agreement:read"],
    row: { ...agreement, state: "draft" }, stale: { partnerId: 8 },
  },
  {
    label: "Receive vendor-owned stock", module: "distributor",
    grants: ["purchase_order:read", "consignment_agreement:read", "stock_quant:read", "stock_quant:create",
      "warehouse:read", "stock_location:read"],
    row: { ...agreement, state: "active", stockLocation: "5", consignedQuantity: 3 },
    stale: { stockLocation: "6" },
  },
  {
    label: "Reopen timesheet", module: "projects",
    grants: ["project_timesheet:read", "project_timesheet:validate"],
    row: { projectId: 3, validationStatus: "validated", unitAmount: 2, date: "2026-03-02",
      isTimerRunning: false, writeDate: "2026-03-03", timesheetInvoiceId: null },
    stale: { unitAmount: 3 },
  },
]

for (const { label, module, grants, row, stale } of reviewedCommands) {
  test(`${label} checks the same grants for search, typed review and final dispatch`, async t => {
    const request = `/review ${label} #21`
    const choices = (missing?: string) => reviewedActionsFor({
      allowedModules: [module],
      allows: (resource, action) => grants.includes(`${resource}:${action}`) && missing !== `${resource}:${action}`,
    })
    const selected = choices()
    const action = selected.find(item => item.label === label)!
    assert.deepEqual(matchingActions(selected, label), [action])
    assert.equal(reviewIntent(request, selected)?.request?.record, "21")
    const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
      scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }
    const inspect = (fields = {}, actor = scope.actorIdentity) => inspectModuleRecord(action, 21n, { ...scope, actorIdentity: actor },
      { ...row, companyId: 4, organizationId: 7, id: 21, ...fields })
    const writes = t.mock.method(globalThis, "fetch", async () => Response.json({}))
    const reviewed = inspect()
    const values = { quantity: "1", cost: "1", reason: "Correct hours" }
    for (const missing of grants) {
      const reduced = choices(missing)
      assert.deepEqual(matchingActions(reduced, label), [], missing)
      assert.equal(reviewIntent(request, reduced)?.request, undefined, missing)
      let live = selected
      await assert.rejects(runModuleStep(reviewed, "", () => live.includes(action), async () => assert.fail(),
        async () => { live = reduced; return inspect() }, values), /access changed/)
    }
    for (const fresh of [inspect(stale), inspect({}, "cd".repeat(32))]) {
      await assert.rejects(runModuleStep(reviewed, "", () => true, async () => assert.fail(), async () => fresh, values),
        /access changed/)
    }
    assert.equal(writes.mock.callCount(), 0)
  })
}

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
