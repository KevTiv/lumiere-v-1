import assert from "node:assert/strict"
import test from "node:test"
import { defineStateDomain } from "./state-decoder"
import {
  accountMoveState,
  expenseSheetState,
  expenseState,
  fiscalYearState,
  fleetInspectionOutcome,
  fleetVehicleStatus,
  hrContractState,
  hrLeaveState,
  hrPayslipState,
  manufacturingOrderState,
  posOrderState,
  projectTaskState,
  purchaseInvoiceStatus,
  purchaseOrderLineState,
  purchaseOrderState,
  purchaseRequisitionState,
  reportState,
  saleOrderState,
  workflowInstanceState,
  workflowVersionStatus,
} from "./state-registry"

const domains = [
  accountMoveState,
  expenseSheetState,
  expenseState,
  fiscalYearState,
  fleetInspectionOutcome,
  fleetVehicleStatus,
  hrContractState,
  hrLeaveState,
  hrPayslipState,
  manufacturingOrderState,
  posOrderState,
  projectTaskState,
  purchaseInvoiceStatus,
  purchaseOrderLineState,
  purchaseOrderState,
  purchaseRequisitionState,
  reportState,
  saleOrderState,
  workflowInstanceState,
  workflowVersionStatus,
]

test("all registered IDs round-trip through SDK tags and HTTP SATS unit variants", () => {
  assert.equal(new Set(domains.map((domain) => domain.field)).size, domains.length)
  for (const domain of domains) {
    for (const id of domain.ids) {
      const camel = id[0].toLowerCase() + id.slice(1)
      for (const input of [id, { tag: id }, { [id]: [] }, { [camel]: [] }, { [camel]: {} }]) {
        assert.deepEqual(domain.decode(input), { kind: "known", id })
        assert.equal(domain.id(input), id)
        assert.equal(domain.isId(input), input === id)
      }
    }
  }
})

test("wire aliases stay local to the owning domain", () => {
  for (const value of ["Cancel", "cancel", { tag: "Cancel" }, { cancel: [] }]) {
    assert.deepEqual(saleOrderState.decode(value), { kind: "known", id: "Cancelled" })
    assert.equal(saleOrderState.id(value), "Cancelled")
    assert.equal(saleOrderState.isId(value), false)
    assert.deepEqual(workflowInstanceState.decode(value), { kind: "unknown" })
  }
  for (const value of ["ToApprove", "toApprove", "to_approve", "toapprove"]) {
    assert.deepEqual(saleOrderState.decode(value), { kind: "known", id: "ToApprove" })
  }
  assert.deepEqual(workflowInstanceState.decode("Complete"), { kind: "known", id: "Completed" })
  assert.deepEqual(workflowInstanceState.decode("Exception"), { kind: "known", id: "Failed" })
  assert.deepEqual(workflowVersionStatus.decode("Complete"), { kind: "unknown" })
  assert.deepEqual(purchaseOrderState.decode("Sale"), { kind: "unknown" })
  assert.deepEqual(saleOrderState.decode("Purchase"), { kind: "unknown" })
})

test("distinct fiscal year identities survive a shared translation", () => {
  assert.deepEqual(fiscalYearState.decode("Locked"), { kind: "known", id: "Locked" })
  assert.deepEqual(fiscalYearState.decode("Closed"), { kind: "known", id: "Closed" })
  assert.deepEqual(fiscalYearState.decode("Byafunzwe"), { kind: "unknown" })
  assert.deepEqual(fiscalYearState.decode("Imefungwa"), { kind: "unknown" })
})

test("localized, unknown, inherited and malformed values cannot select a state", () => {
  for (const value of [
    null,
    undefined,
    true,
    0,
    "0",
    "Future",
    "Draft ",
    "DRAFT",
    "To Approve",
    "to__approve",
    "Annulé",
    "Confirmed",
    "constructor",
    "__proto__",
    ["Draft"],
    {},
    { tag: 1 },
    { tag: "Draft", value: [] },
    { Draft: null },
    { Draft: false },
    { draft: [1] },
    { Draft: { id: 1 } },
    { Draft: [], Sent: [] },
    { tag: "Draft", Sent: [] },
    Object.create({ tag: "Draft" }),
    {
      get tag() {
        throw new Error("do not evaluate accessors")
      },
    },
  ]) {
    assert.deepEqual(saleOrderState.decode(value), { kind: "unknown" })
    assert.equal(saleOrderState.id(value), undefined)
    assert.equal(saleOrderState.isId(value), false)
  }
})

test("ambiguous read-model spellings cannot silently select a variant", () => {
  assert.throws(
    () => defineStateDomain({ field: "example.state", ids: ["ToClose", "Toclose"] }),
    /Ambiguous wire tag/,
  )
})
