import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { adapterWarnings, auditOperations, automationCoverage, subjectGaps } from "./automation-coverage"

test("a snapshot adapter alone cannot advertise a runnable subject", () => {
  assert.deepEqual(subjectGaps(new Set(["purchase_order", "stock_picking"]), new Set(["purchase_order"])), [
    "stock_picking",
  ])
})

test("missing and improperly exposed adapters fail closed", () => {
  assert.throws(() => auditOperations([]), /erp.create_workflow/)
  assert.throws(
    () =>
      auditOperations([
        {
          contract_operation_id: "erp.create_workflow",
          application: { scope: { organization: {} }, exposure: "denied" },
        },
      ]),
    /erp.create_workflow/,
  )
})

test("audit joins reviewed operations and assistant bindings without promoting native forms to executable actions", () => {
  const inventory = automationCoverage(resolve(process.cwd(), "../.."))
  const modules = new Map(inventory.surfaces.map((surface) => [surface.id, surface]))
  assert.ok(modules.get("sales")?.executable.includes("sale_order"))
  assert.equal(modules.get("crm")?.draft, "partial")
  assert.equal(modules.get("crm")?.execute, "missing")
  assert.equal(modules.get("workflows")?.simulate, "supported")
  assert.ok(
    inventory.operations.some((o) => o.id === "erp.record_workflow_outbox_result" && o.exposure === "denied"),
  )
  assert.ok(
    inventory.agentCapabilities.some(
      (c) => c.capability_key === "inventory.products.read" && c.risk === "read_only",
    ),
  )
  assert.ok(inventory.workflow.snapshots.includes("stock_picking"))
  assert.deepEqual(
    inventory.workflow.missingStart.filter((s) => s !== "stock_picking"),
    [],
  )
})

test("simulated timers and creation-order history are surfaced as gaps", () => {
  const simulation = "WorkflowNodeKind::Timer"
  const history = 'select_ids(self, "ai_chat_session", &scope, 1, high, limit, true)'
  assert.equal(adapterWarnings(simulation, "", history).length, 2)
  assert.deepEqual(
    adapterWarnings(
      simulation,
      "create_workflow_timer_internal(ctx, params)",
      "mod session_order;" + history,
    ),
    [],
  )
})
