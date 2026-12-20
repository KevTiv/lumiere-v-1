import assert from "node:assert/strict"
import test from "node:test"
import {
  buildSelectiveAllocationCorrectionRequest,
  projectReceiptAllocations,
} from "./allocation-unwind-model"

const baseTransaction = {
  id: 500n,
  organizationId: 1n,
  companyId: 4n,
  currencyId: 7n,
  settlementAmount: 90,
  status: { tag: "Posted" },
}
const baseMoves = [
  { id: 101n, name: "INV/2026/A" },
  { id: 102n, name: "INV/2026/B" },
  { id: 103n, name: "INV/2026/C" },
]
const baseMoveLines = [
  { id: 1001n, moveId: 101n, name: "Invoice A receivable" },
  { id: 1002n, moveId: 102n, name: "Invoice B receivable" },
  { id: 1003n, moveId: 103n, name: "Invoice C receivable" },
]
const baseReconciliations = [
  {
    id: 1n,
    paymentTransactionId: 500n,
    allocatedMoveLineId: 1001n,
    allocatedAmount: 50,
    writeOffAmount: 0,
    currencyId: 7n,
    isReversal: false,
    reversedReconciliationId: null,
  },
  {
    id: 2n,
    paymentTransactionId: 500n,
    allocatedMoveLineId: 1002n,
    allocatedAmount: 40,
    writeOffAmount: 0,
    currencyId: 7n,
    isReversal: false,
    reversedReconciliationId: null,
  },
]

test("FIN-02: releases invoice B (40) only while keeping invoice A (50) paid, leaving 40 available and cash (90) unchanged", () => {
  const projection = projectReceiptAllocations({
    transaction: baseTransaction,
    reconciliations: baseReconciliations,
    moveLines: baseMoveLines,
    moves: baseMoves,
    decimalPlaces: 2,
  })
  assert.ok(projection)
  assert.equal(projection.cashMinor, 9000n)
  assert.equal(projection.totalAllocatedMinor, 9000n)
  assert.equal(projection.availableMinor, 0n)
  assert.equal(projection.activeAllocations.length, 2)

  const result = buildSelectiveAllocationCorrectionRequest(
    projection,
    {
      action: "release",
      idempotencyKey: "release-b-1",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "Customer remittance applies to Invoice C, not Invoice B",
      approvalReference: "APPROVAL-42",
      approvedBy: "finance-manager",
      accountingPeriodOpen: true,
    },
    0,
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.preview.cashAmountMinorAfter, 9000n)
  assert.equal(result.preview.releasedAmountMinor, 4000n)
  assert.equal(result.preview.releasedInvoiceResidualAfterMinor, 4000n)
  assert.equal(result.preview.receiptAvailableMinorAfter, 4000n)
  assert.deepEqual(result.preview.remainingAllocationIds, [1n])

  const parsedMeta = JSON.parse(result.params.metadata ?? "{}") as {
    allocationCorrection?: {
      action?: string
      reconciliationId?: number
      approvalReference?: string
      approvedBy?: string
    }
  }
  assert.equal(parsedMeta.allocationCorrection?.action, "release")
  assert.equal(parsedMeta.allocationCorrection?.reconciliationId, 2)
  assert.equal(parsedMeta.allocationCorrection?.approvalReference, "APPROVAL-42")
  assert.equal(parsedMeta.allocationCorrection?.approvedBy, "finance-manager")
})

test("FIN-02: reassigns invoice B (40) to invoice C (60) leaving 20 open on C, 0 available on receipt, and cash (90) unchanged", () => {
  const projection = projectReceiptAllocations({
    transaction: baseTransaction,
    reconciliations: baseReconciliations,
    moveLines: baseMoveLines,
    moves: baseMoves,
    decimalPlaces: 2,
  })
  assert.ok(projection)

  const result = buildSelectiveAllocationCorrectionRequest(
    projection,
    {
      action: "reassign",
      idempotencyKey: "reassign-b-to-c-1",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "Reassign 40 from Invoice B to Invoice C",
      approvalReference: "APPROVAL-43",
      accountingPeriodOpen: true,
      targetMoveLineId: 1003n,
      targetOpenResidual: 60,
    },
    0,
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.preview.cashAmountMinorAfter, 9000n)
  assert.equal(result.preview.releasedInvoiceResidualAfterMinor, 4000n)
  assert.equal(result.preview.reassignedAmountMinor, 4000n)
  assert.equal(result.preview.targetInvoiceResidualAfterMinor, 2000n)
  assert.equal(result.preview.receiptAvailableMinorAfter, 0n)
  assert.deepEqual(result.preview.remainingAllocationIds, [1n])
})

test("FIN-02: rejects missing reason, missing approval reference, closed accounting period, or over-residual reassignment", () => {
  const projection = projectReceiptAllocations({
    transaction: baseTransaction,
    reconciliations: baseReconciliations,
    moveLines: baseMoveLines,
    moves: baseMoves,
    decimalPlaces: 2,
  })
  assert.ok(projection)

  assert.equal(
    buildSelectiveAllocationCorrectionRequest(projection, {
      action: "release",
      idempotencyKey: "k1",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "  ",
      approvalReference: "APPROVAL-42",
      accountingPeriodOpen: true,
    }).ok,
    false,
  )

  assert.equal(
    buildSelectiveAllocationCorrectionRequest(projection, {
      action: "release",
      idempotencyKey: "k2",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "Valid reason",
      approvalReference: "",
      accountingPeriodOpen: true,
    }).ok,
    false,
  )

  assert.equal(
    buildSelectiveAllocationCorrectionRequest(projection, {
      action: "release",
      idempotencyKey: "k3",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "Valid reason",
      approvalReference: "APPROVAL-42",
      accountingPeriodOpen: false,
    }).ok,
    false,
  )

  assert.equal(
    buildSelectiveAllocationCorrectionRequest(projection, {
      action: "reassign",
      idempotencyKey: "k4",
      companyId: 4n,
      paymentTransactionId: 500n,
      reconciliationId: 2n,
      currencyId: 7n,
      reason: "Valid reason",
      approvalReference: "APPROVAL-42",
      accountingPeriodOpen: true,
      targetMoveLineId: 1003n,
      targetOpenResidual: 25,
      reassignedAmount: 40,
    }).ok,
    false,
  )
})
