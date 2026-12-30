import assert from "node:assert/strict"
import test from "node:test"

import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import {
  captureReplenishmentExecutionSnapshot,
  observeReplenishmentExecution,
  type ReplenishmentExecutionReads,
} from "./replenishment-execute"

const input = { ruleId: "9", idempotencyKey: "key-1" }
const poRef = (id: string) => ({ resource: "purchase_order", id, module: "purchasing", context: "inventory" })
const pickingRef = (id: string) => ({ resource: "stock_picking", id, module: "inventory" })

const idle: RowValueMap = { id: 9, lastRun: null, metadata: null }
const ran = (demandType: string, demandId: number | null, lastRun = "2026-12-29T10:00:00Z"): RowValueMap => ({
  id: 9,
  lastRun,
  metadata: JSON.stringify({ last_available: 1, order_qty: 0, demand_type: demandType, demand_id: demandId }),
})

/** Capture `before`, then observe `after`. Omitted lists could not be read. */
function run(before: ReplenishmentExecutionReads, after: ReplenishmentExecutionReads) {
  const snapshot = captureReplenishmentExecutionSnapshot(input, before)
  assert.ok(snapshot)
  return observeReplenishmentExecution(snapshot, after)
}

const empty = { purchaseOrders: [], stockPickings: [] }

test("the rule's record confirms a created draft PO", () => {
  assert.deepEqual(
    run(
      { rules: [idle], ...empty },
      { rules: [ran("buy", 30)], purchaseOrders: [{ id: 30, partnerRef: "RPL-9" }], stockPickings: [] },
    ),
    { outcome: "applied", createdRecords: [poRef("30")], next: poRef("30") },
  )
})

test("the rule's record confirms a created transfer", () => {
  assert.deepEqual(
    run(
      { rules: [idle], ...empty },
      { rules: [ran("transfer", 40)], purchaseOrders: [], stockPickings: [{ id: 40, name: "INT-RPL-9", state: "draft" }] },
    ),
    { outcome: "applied", createdRecords: [pickingRef("40")], next: pickingRef("40") },
  )
})

test("sufficient stock is a confirmed success that creates nothing, even beside an older open PO", () => {
  const older = { id: 31, partnerRef: "RPL-9" }
  for (const purchaseOrders of [[], [older]]) {
    assert.deepEqual(
      run(
        { rules: [idle], purchaseOrders, stockPickings: [] },
        { rules: [ran("none", null)], purchaseOrders, stockPickings: [] },
      ),
      { outcome: "applied", note: "restock_not_needed" },
    )
  }
})

test("a denied PO list is confirmed by the rule without claiming a created or openable record", () => {
  assert.deepEqual(
    run({ rules: [idle], stockPickings: [] }, { rules: [ran("buy", 30)], stockPickings: [] }),
    { outcome: "applied", note: "restock_record_restricted" },
  )
})

test("a denied PO list still allows a visible transfer to be reported", () => {
  assert.deepEqual(
    run(
      { rules: [idle], stockPickings: [] },
      { rules: [ran("transfer", 40)], stockPickings: [{ id: 40, name: "INT-RPL-9", state: "draft" }] },
    ),
    { outcome: "applied", createdRecords: [pickingRef("40")], next: pickingRef("40") },
  )
})

test("a reused demand is not reported as created", () => {
  const purchaseOrders = [{ id: 31, partnerRef: "RPL-9" }]
  assert.deepEqual(
    run(
      { rules: [ran("buy", 31, "2026-12-28T10:00:00Z")], purchaseOrders, stockPickings: [] },
      { rules: [ran("buy", 31)], purchaseOrders, stockPickings: [] },
    ),
    { outcome: "applied", next: poRef("31") },
  )
})

test("an unchanged last_run is not proof, whatever the previous run recorded", () => {
  const purchaseOrders = [{ id: 31, partnerRef: "RPL-9" }]
  const reads = { rules: [ran("buy", 31)], purchaseOrders, stockPickings: [] }
  assert.deepEqual(run(reads, reads), {})
})

test("last_run compares serialized timestamps, including bigint micros", () => {
  const before = { id: 9, last_run: { some: 1n }, metadata: null }
  const after = { ...ran("none", null), lastRun: { some: 2n } }
  assert.equal(run({ rules: [before], ...empty }, { rules: [after], ...empty }).outcome, "applied")
})

test("lists that contradict the rule's record are not confirmed", () => {
  const before = { rules: [idle], ...empty }
  const rules = [ran("buy", 30)]
  assert.deepEqual(run(before, { rules, purchaseOrders: [{ id: 99, partnerRef: "RPL-9" }], stockPickings: [] }), {})
  assert.deepEqual(
    run(before, {
      rules,
      purchaseOrders: [{ id: 30, partnerRef: "RPL-9" }, { id: 31, partnerRef: "RPL-9" }],
      stockPickings: [],
    }),
    {},
  )
})

test("hidden rule fields fall back to exact list evidence", () => {
  const rules = [{ id: 9 }]
  const po = { id: 30, partnerRef: "RPL-9" }
  const picking = { id: 40, name: "INT-RPL-9", state: "draft" }
  assert.deepEqual(run({ rules, ...empty }, { rules, purchaseOrders: [po], stockPickings: [] }), {
    outcome: "applied", createdRecords: [poRef("30")], next: poRef("30"),
  })
  assert.deepEqual(run({ rules, ...empty }, { rules, purchaseOrders: [], stockPickings: [picking] }), {
    outcome: "applied", createdRecords: [pickingRef("40")], next: pickingRef("40"),
  })
  // Idempotent replay keeps the exact same demand.
  assert.deepEqual(
    run({ rules, purchaseOrders: [po], stockPickings: [] }, { rules, purchaseOrders: [po], stockPickings: [] }),
    { outcome: "applied", next: poRef("30") },
  )
  assert.deepEqual(
    run({ rules, purchaseOrders: [], stockPickings: [picking] }, { rules, purchaseOrders: [], stockPickings: [picking] }),
    { outcome: "applied", next: pickingRef("40") },
  )
  // Nothing visible anywhere proves nothing.
  assert.deepEqual(run({ rules, ...empty }, { rules, ...empty }), {})
})

test("without the rule's record, a list denied before or after dispatch proves nothing", () => {
  const purchaseOrders = [{ id: 30, partnerRef: "RPL-9" }]
  assert.deepEqual(run({ stockPickings: [] }, { purchaseOrders, stockPickings: [] }), {})
  assert.deepEqual(run(empty, { purchaseOrders }), {})
})

test("closed orders and transfers do not count as pre-existing demand", () => {
  const snapshot = captureReplenishmentExecutionSnapshot(input, {
    purchaseOrders: [
      { id: 31, partnerRef: "RPL-9", state: { tag: "Done" } },
      { id: 32, partnerRef: "RPL-9", state: "Cancelled" },
    ],
    stockPickings: [{ id: 42, name: "INT-RPL-9", state: "done" }],
  })
  assert.ok(snapshot)
  assert.equal(snapshot.poIdBefore, undefined)
  assert.equal(snapshot.pickingIdBefore, undefined)
})

test("more than one compatible open PO fails preflight instead of guessing which one", () => {
  assert.equal(
    captureReplenishmentExecutionSnapshot(input, {
      purchaseOrders: [{ id: 31, partnerRef: "RPL-9" }, { id: 32, partnerRef: "RPL-9" }],
      stockPickings: [],
    }),
    undefined,
  )
})
