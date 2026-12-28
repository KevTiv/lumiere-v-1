import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import {
  adapterWarnings,
  auditEvidence,
  auditOperations,
  automationCoverage,
  checkRouteClassification,
  hasWarehouseCapture,
  liveBindings,
  recordTriggerReferences,
  subjectGaps,
} from "./automation-coverage"

const root = resolve(process.cwd(), "../..")
const inventory = automationCoverage(root)
const modules = new Map(inventory.surfaces.map((surface) => [surface.id, surface]))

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

test("every finance-alpha surface is classified, including the non-route assistant", () => {
  const reviewed = [
    "accounting",
    "ai-assistant",
    "ai-harness",
    "ai-skills",
    "approvals",
    "calendar",
    "crm",
    "distributor",
    "documents",
    "expenses",
    "farm-batches",
    "fleet",
    "forensics",
    "helpdesk",
    "hr",
    "inventory",
    "manufacturing",
    "overview",
    "pos",
    "products",
    "projects",
    "proposals",
    "purchasing",
    "reports",
    "sales",
    "settings",
    "subscriptions",
    "tasks",
    "warehouse",
    "workflows",
  ]
  assert.deepEqual(
    inventory.surfaces.map((row) => row.id).sort(),
    reviewed,
    "Review the evidence for changes to the finance-alpha surface catalog",
  )
  assert.throws(() => checkRouteClassification(["new-module"]), /Classify \/new-module/)
  assert.throws(() => checkRouteClassification([]), /Missing finance-alpha module page/)
  for (const row of inventory.surfaces) {
    for (const proof of Object.values(row.proof)) {
      assert.deepEqual(proof.absent, [], row.id)
      if (proof.status === "supported" || proof.status === "partial") {
        assert.ok(proof.bindings.length && proof.sources.length && proof.tests.length, row.id)
      }
    }
  }
})

test("missing references and unbound surfaces cannot advertise supported actions", () => {
  const proof = auditEvidence(
    root,
    "supported",
    ["simulate"],
    ["frontend/web/scripts/automation-coverage.ts"],
    ["absent.fixture.test.ts"],
  )
  assert.equal(proof.status, "unknown")
  assert.deepEqual(proof.absent, ["absent.fixture.test.ts"])
  assert.deepEqual(proof.tests, [])
  assert.equal(modules.get("ai-assistant")?.render, "unknown")
  assert.equal(modules.get("sales")?.render, "supported")
  assert.deepEqual(modules.get("workflows")?.proof.simulate.bindings, ["erp.simulate_workflow"])
})

test("UI listeners, no-op hooks and workflow dispatch are separate evidence", () => {
  const hooks =
    "function useNoopModuleSubscription() {}\nfunction useLiveModuleSubscription() { useModuleSubscription(keys) }"
  assert.deepEqual(liveBindings("useNoopModuleSubscription()", hooks), [])
  assert.deepEqual(liveBindings("useLiveModuleSubscription()", hooks), ["useLiveModuleSubscription"])
  assert.deepEqual(recordTriggerReferences("enum WorkflowTrigger { RecordChanged, RecordCreated }"), [])
  assert.deepEqual(recordTriggerReferences("WorkflowTrigger::RecordChanged => fire()"), ["RecordChanged"])
  assert.equal(modules.get("sales")?.listen, "partial")
  assert.equal(modules.get("workflows")?.listen, "unknown")
  assert.notEqual(modules.get("sales")?.subscribe, "supported")
})

test("offline availability follows the resource and the calling workspace", () => {
  const inventoryProof = modules.get("inventory")?.proof.offline
  assert.equal(inventoryProof?.status, "partial")
  assert.deepEqual(inventoryProof.bindings, ["product-categories-read", "warehouse-observations"])
  assert.ok(inventoryProof.tests.includes("frontend/packages/offline/tests/browser/grants.spec.ts"))
  assert.ok(inventoryProof.tests.includes("frontend/web/lib/warehouse-sync-outbox.test.ts"))
  assert.ok(inventoryProof.sources.includes("api-server/src/routes/offline/warehouse.rs"))
  // Redirects into Inventory cannot advertise offline support of their own.
  for (const route of ["products", "warehouse"]) {
    assert.equal(modules.get(route)?.proof.offline.status, "unknown")
  }
  assert.deepEqual(modules.get("expenses")?.proof.offline.bindings, ["expense-capture"])
  assert.deepEqual(modules.get("projects")?.proof.offline.bindings, ["timesheet-retry"])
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

test("an unmounted panel or a local queue alone cannot establish warehouse sync", () => {
  const mount = 'workspace === "inventory" && <WarehouseOfflinePanel />'
  const queue = "enqueueWarehouseOutboxItem(scope, draft)"
  const calls = queue + "; syncWarehouseOutboxItem(scope, key, useWarehouseSyncTransport())"
  assert.equal(hasWarehouseCapture(mount, queue), false)
  assert.equal(hasWarehouseCapture("import { WarehouseOfflinePanel } from './panel'", calls), false)
  assert.equal(hasWarehouseCapture(mount.replace('"inventory"', '"products"'), calls), false)
  assert.equal(hasWarehouseCapture(mount, calls), true)
})
