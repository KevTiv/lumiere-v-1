import type { AllocatePaymentParams } from "@lumiere/stdb/types"
import { paymentMoneyMinor } from "@lumiere/erp-shared/payment-allocation-projection"
import { paymentAmount, paymentId, type PaymentLookupRow } from "./payment-workflow-model"

export type SelectiveCorrectionAction = "release" | "reassign"

export interface ActiveReceiptAllocation {
  readonly reconciliationId: bigint
  readonly paymentTransactionId: bigint
  readonly moveLineId: bigint
  readonly invoiceId: bigint | null
  readonly invoiceLabel: string
  readonly allocatedAmount: number
  readonly allocatedMinor: bigint
  readonly writeOffAmount: number
  readonly currencyId: bigint
}

export interface ReceiptAllocationProjection {
  readonly paymentTransactionId: bigint
  readonly cashAmount: number
  readonly cashMinor: bigint
  readonly totalAllocatedMinor: bigint
  readonly availableMinor: bigint
  readonly decimalPlaces: number
  readonly activeAllocations: readonly ActiveReceiptAllocation[]
}

export interface SelectiveCorrectionInput {
  readonly action: SelectiveCorrectionAction
  readonly idempotencyKey: string
  readonly companyId: bigint
  readonly paymentTransactionId: bigint
  readonly reconciliationId: bigint
  readonly currencyId: bigint
  readonly reason: string
  readonly approvalReference: string
  readonly approvedBy?: string
  readonly accountingPeriodOpen: boolean
  readonly correctionDateMicros?: string
  readonly targetMoveLineId?: bigint
  readonly targetOpenResidual?: number
  readonly reassignedAmount?: number
}

export interface SelectiveReleasePreview {
  readonly cashAmountMinorAfter: bigint
  readonly receiptAvailableMinorAfter: bigint
  readonly releasedAmountMinor: bigint
  readonly releasedInvoiceResidualAfterMinor: bigint
  readonly reassignedAmountMinor: bigint
  readonly targetInvoiceResidualAfterMinor: bigint | null
  readonly remainingAllocationIds: readonly bigint[]
}

export type SelectiveCorrectionBuildResult =
  | { readonly ok: true; readonly params: AllocatePaymentParams; readonly preview: SelectiveReleasePreview }
  | { readonly ok: false; readonly message: string }

/**
 * Project all active (unreversed) allocations on a posted operational receipt
 * alongside its invariant cash total and remaining unapplied balance.
 */
export function projectReceiptAllocations(input: {
  readonly transaction: PaymentLookupRow
  readonly reconciliations: readonly PaymentLookupRow[]
  readonly moveLines: readonly PaymentLookupRow[]
  readonly moves: readonly PaymentLookupRow[]
  readonly decimalPlaces: number
}): ReceiptAllocationProjection | null {
  const txId = paymentId(input.transaction.id)
  const cashAmount = paymentAmount(input.transaction.settlementAmount)
  if (!txId || cashAmount == null || cashAmount <= 0) return null
  const cashMinor = paymentMoneyMinor(cashAmount, input.decimalPlaces)
  if (cashMinor == null || cashMinor <= 0n) return null

  const related = input.reconciliations.filter((row) => paymentId(row.paymentTransactionId) === txId)
  const reversedIds = new Set<string>(
    related
      .filter((row) => row.isReversal === true)
      .map((row) => paymentId(row.reversedReconciliationId))
      .filter((id): id is bigint => id != null)
      .map(String),
  )

  const lineById = new Map<string, PaymentLookupRow>()
  for (const line of input.moveLines) {
    const id = paymentId(line.id)
    if (id != null) lineById.set(String(id), line)
  }
  const moveById = new Map<string, PaymentLookupRow>()
  for (const move of input.moves) {
    const id = paymentId(move.id)
    if (id != null) moveById.set(String(id), move)
  }

  const activeAllocations: ActiveReceiptAllocation[] = []
  let totalAllocatedMinor = 0n

  for (const row of related) {
    if (row.isReversal === true) continue
    const recId = paymentId(row.id)
    const moveLineId = paymentId(row.allocatedMoveLineId)
    const currencyId = paymentId(row.currencyId)
    const allocatedAmount = paymentAmount(row.allocatedAmount)
    const writeOffAmount = paymentAmount(row.writeOffAmount) ?? 0
    if (!recId || !moveLineId || !currencyId || allocatedAmount == null || allocatedAmount <= 0) continue
    if (reversedIds.has(String(recId))) continue
    const allocatedMinor = paymentMoneyMinor(allocatedAmount, input.decimalPlaces)
    if (allocatedMinor == null || allocatedMinor <= 0n) continue

    const line = lineById.get(String(moveLineId))
    const invoiceId = line ? paymentId(line.moveId) : null
    const move = invoiceId != null ? moveById.get(String(invoiceId)) : undefined
    const moveName = typeof move?.name === "string" && move.name.trim() !== "" ? move.name.trim() : null
    const lineName = typeof line?.name === "string" && line.name.trim() !== "" ? line.name.trim() : null
    const invoiceLabel = moveName ?? lineName ?? (invoiceId != null ? `Invoice #${invoiceId}` : `Item #${moveLineId}`)

    totalAllocatedMinor += allocatedMinor
    activeAllocations.push({
      reconciliationId: recId,
      paymentTransactionId: txId,
      moveLineId,
      invoiceId,
      invoiceLabel,
      allocatedAmount,
      allocatedMinor,
      writeOffAmount,
      currencyId,
    })
  }

  const availableMinor = cashMinor > totalAllocatedMinor ? cashMinor - totalAllocatedMinor : 0n
  return {
    paymentTransactionId: txId,
    cashAmount,
    cashMinor,
    totalAllocatedMinor,
    availableMinor,
    decimalPlaces: input.decimalPlaces,
    activeAllocations,
  }
}

/**
 * Validate reason, approval, open accounting period, and exact minor-unit
 * balances, then build the `AllocatePaymentParams` payload carrying the
 * `"allocationCorrection"` directive (zero SpacetimeDB contract drift).
 */
export function buildSelectiveAllocationCorrectionRequest(
  projection: ReceiptAllocationProjection,
  input: SelectiveCorrectionInput,
  currentReleasedLineResidual = 0,
): SelectiveCorrectionBuildResult {
  if (!input.accountingPeriodOpen) {
    return { ok: false, message: "An open accounting period is required to release or reassign an allocation." }
  }
  const reason = input.reason.trim()
  if (reason.length < 3 || reason.length > 2000) {
    return { ok: false, message: "Enter a clear reason between 3 and 2000 characters." }
  }
  const approvalReference = input.approvalReference.trim()
  if (approvalReference.length === 0 || approvalReference.length > 256) {
    return { ok: false, message: "An approval reference is required before executing this correction." }
  }
  const idempotencyKey = input.idempotencyKey.trim()
  if (idempotencyKey.length === 0 || idempotencyKey.length > 256) {
    return { ok: false, message: "An idempotency key is required." }
  }

  const selected = projection.activeAllocations.find((row) => row.reconciliationId === input.reconciliationId)
  if (!selected) {
    return { ok: false, message: "The selected allocation is no longer active on this receipt." }
  }

  const currentResidualMinor = paymentMoneyMinor(currentReleasedLineResidual, projection.decimalPlaces)
  const writeOffMinor = paymentMoneyMinor(selected.writeOffAmount, projection.decimalPlaces)
  if (currentResidualMinor == null || currentResidualMinor < 0n || writeOffMinor == null || writeOffMinor < 0n) {
    return { ok: false, message: "Current invoice balance cannot be represented at currency precision." }
  }

  const releasedInvoiceResidualAfterMinor = currentResidualMinor + selected.allocatedMinor + writeOffMinor
  let receiptAvailableMinorAfter = projection.availableMinor + selected.allocatedMinor
  let reassignedAmountMinor = 0n
  let targetInvoiceResidualAfterMinor: bigint | null = null

  if (input.action === "reassign") {
    if (!input.targetMoveLineId || input.targetMoveLineId <= 0n) {
      return { ok: false, message: "Select a target open invoice or bill line to reassign funds to." }
    }
    if (input.targetMoveLineId === selected.moveLineId) {
      return { ok: false, message: "Reassignment target must be different from the released invoice line." }
    }
    const reassignMajor = input.reassignedAmount ?? selected.allocatedAmount
    const reassignMinor = paymentMoneyMinor(reassignMajor, projection.decimalPlaces)
    if (reassignMinor == null || reassignMinor <= 0n) {
      return { ok: false, message: "Reassigned amount must be positive at currency precision." }
    }
    if (reassignMinor > selected.allocatedMinor) {
      return { ok: false, message: "Reassigned amount cannot exceed the released allocation amount." }
    }
    if (input.targetOpenResidual != null) {
      const targetResidualMinor = paymentMoneyMinor(input.targetOpenResidual, projection.decimalPlaces)
      if (targetResidualMinor == null || targetResidualMinor <= 0n || reassignMinor > targetResidualMinor) {
        return { ok: false, message: "Reassigned amount exceeds the target invoice open residual." }
      }
      targetInvoiceResidualAfterMinor = targetResidualMinor - reassignMinor
    }
    reassignedAmountMinor = reassignMinor
    receiptAvailableMinorAfter -= reassignMinor
  }

  const remainingAllocationIds = projection.activeAllocations
    .filter((row) => row.reconciliationId !== selected.reconciliationId)
    .map((row) => row.reconciliationId)

  const directive = {
    allocationCorrection: {
      action: input.action,
      reconciliationId: Number(selected.reconciliationId),
      reason,
      approvalReference,
      ...(input.approvedBy?.trim() ? { approvedBy: input.approvedBy.trim() } : {}),
      ...(input.correctionDateMicros ? { correctionDateMicros: Number(input.correctionDateMicros) } : {}),
      ...(input.action === "reassign" && input.targetMoveLineId != null
        ? {
            targetMoveLineId: Number(input.targetMoveLineId),
            ...(input.reassignedAmount != null ? { reassignedAmount: input.reassignedAmount } : {}),
          }
        : {}),
    },
  }

  return {
    ok: true,
    params: {
      idempotencyKey,
      companyId: input.companyId,
      paymentTransactionId: input.paymentTransactionId,
      allocatedMoveLineId: selected.moveLineId,
      allocatedAmount: selected.allocatedAmount,
      currencyId: input.currencyId,
      writeOffAmount: 0,
      writeOffAccountId: undefined,
      metadata: JSON.stringify(directive),
    },
    preview: {
      cashAmountMinorAfter: projection.cashMinor,
      receiptAvailableMinorAfter,
      releasedAmountMinor: selected.allocatedMinor,
      releasedInvoiceResidualAfterMinor,
      reassignedAmountMinor,
      targetInvoiceResidualAfterMinor,
      remainingAllocationIds,
    },
  }
}
