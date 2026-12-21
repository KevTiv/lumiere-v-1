import assert from "node:assert/strict"
import test from "node:test"

import {
  computeDailyUsedMinor,
  evaluatePayoutApprovalGuard,
  evaluatePayoutCreationGuard,
  evaluatePayoutDispatchGuard,
  summarizePayoutOperations,
  verifyPayoutAccountingLinkage,
  type BeneficiaryRecordView,
  type PayoutLimitPolicyView,
  type PayoutRecordView,
} from "./payout-operations-model"

const VERIFIED_BENEFICIARY: BeneficiaryRecordView = {
  beneficiaryId: "ben-1",
  companyId: 10,
  displayName: "Kigali Supplier Ltd",
  provider: "mtn_momo",
  market: "RW",
  currencyCode: "RWF",
  destinationMasked: "2507…3456",
  reviewStatus: "verified",
  reviewedBy: "compliance-1",
}

const PENDING_BENEFICIARY: BeneficiaryRecordView = {
  ...VERIFIED_BENEFICIARY,
  beneficiaryId: "ben-pending",
  reviewStatus: "pending_review",
  reviewedBy: null,
}

const LIMIT_POLICY: PayoutLimitPolicyView = {
  companyId: 10,
  currencyCode: "RWF",
  perTransactionLimitMinor: 500_000n,
  dailyLimitMinor: 1_000_000n,
}

function makePayout(overrides: Partial<PayoutRecordView> = {}): PayoutRecordView {
  return {
    id: 1,
    companyId: 10,
    movementKind: "external_payout",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 250_000n,
    beneficiaryId: "ben-1",
    beneficiaryDisplayName: "Kigali Supplier Ltd",
    beneficiaryDestinationMasked: "2507…3456",
    providerReference: "payout-10-1-uuid",
    memo: "Supplier bill",
    requesterId: "alice",
    approverId: null,
    deniedBy: null,
    revokedBy: null,
    decisionReason: null,
    state: "pending_approval",
    dispatchAttempts: 0,
    statusInquiryAttempts: 0,
    providerReceipt: null,
    ledgerEntry: null,
    compensatingEntry: null,
    createdAtMs: 1_750_000_000_000,
    ...overrides,
  }
}

test("PAY-04 UI model: blocks refund recording confusion, unverified beneficiary, and over-limit amounts", () => {
  const refundAttempt = evaluatePayoutCreationGuard({
    movementKind: "ledger_refund_recording",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 100_000n,
    beneficiary: VERIFIED_BENEFICIARY,
    limitPolicy: LIMIT_POLICY,
    dailyUsedMinor: 0n,
  })
  assert.equal(refundAttempt.allowed, false)
  assert.equal(refundAttempt.code, "refund_recording_cannot_dispatch")

  const unverifiedAttempt = evaluatePayoutCreationGuard({
    movementKind: "external_payout",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 100_000n,
    beneficiary: PENDING_BENEFICIARY,
    limitPolicy: LIMIT_POLICY,
    dailyUsedMinor: 0n,
  })
  assert.equal(unverifiedAttempt.allowed, false)
  assert.equal(unverifiedAttempt.code, "beneficiary_not_verified")

  const overPerTx = evaluatePayoutCreationGuard({
    movementKind: "external_payout",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 500_001n,
    beneficiary: VERIFIED_BENEFICIARY,
    limitPolicy: LIMIT_POLICY,
    dailyUsedMinor: 0n,
  })
  assert.equal(overPerTx.allowed, false)
  assert.equal(overPerTx.code, "per_transaction_limit_exceeded")

  const overDaily = evaluatePayoutCreationGuard({
    movementKind: "external_payout",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 250_000n,
    beneficiary: VERIFIED_BENEFICIARY,
    limitPolicy: LIMIT_POLICY,
    dailyUsedMinor: 800_000n,
  })
  assert.equal(overDaily.allowed, false)
  assert.equal(overDaily.code, "daily_limit_exceeded")

  const ok = evaluatePayoutCreationGuard({
    movementKind: "external_payout",
    provider: "mtn_momo",
    market: "RW",
    currencyCode: "RWF",
    sandbox: true,
    amountMinor: 250_000n,
    beneficiary: VERIFIED_BENEFICIARY,
    limitPolicy: LIMIT_POLICY,
    dailyUsedMinor: 400_000n,
  })
  assert.equal(ok.allowed, true)
})

test("PAY-04 UI model: enforces SoD approval and routes timeout strictly to status inquiry", () => {
  const pending = makePayout()

  const selfApprove = evaluatePayoutApprovalGuard({
    payout: pending,
    currentActorId: "alice",
    hasApprovalPermission: true,
  })
  assert.equal(selfApprove.allowed, false)
  assert.equal(selfApprove.code, "self_approval_forbidden")

  const distinctApprove = evaluatePayoutApprovalGuard({
    payout: pending,
    currentActorId: "bob",
    hasApprovalPermission: true,
  })
  assert.equal(distinctApprove.allowed, true)

  const timedOut = makePayout({
    state: "status_inquiry_required",
    approverId: "bob",
    dispatchAttempts: 1,
    ledgerEntry: { entryId: 1001, entryRef: "JE-PAYOUT-1", signedAmountMinor: 250_000n, currencyCode: "RWF" },
  })
  const dispatchGuard = evaluatePayoutDispatchGuard(timedOut)
  assert.equal(dispatchGuard.canExecute, false)
  assert.equal(dispatchGuard.canRunStatusInquiry, true)

  const denied = makePayout({ state: "denied", deniedBy: "bob" })
  assert.equal(evaluatePayoutDispatchGuard(denied).canExecute, false)
  assert.equal(evaluatePayoutDispatchGuard(denied).canRunStatusInquiry, false)
})

test("PAY-04 UI model: verifies linked receipt, ledger entry, compensating entry, and daily summary", () => {
  const completed = makePayout({
    state: "completed",
    approverId: "bob",
    dispatchAttempts: 1,
    providerReceipt: {
      provider: "mtn_momo",
      providerReference: "payout-10-1-uuid",
      financialTransactionId: "FIN-1",
      rawStatus: "SUCCESSFUL",
      amountMinor: 250_000n,
      currencyCode: "RWF",
      failureReason: null,
    },
    ledgerEntry: { entryId: 1001, entryRef: "JE-PAYOUT-1", signedAmountMinor: 250_000n, currencyCode: "RWF" },
  })
  const completedLinkage = verifyPayoutAccountingLinkage(completed)
  assert.equal(completedLinkage.verified, true)
  assert.equal(completedLinkage.netLedgerImpactMinor, 250_000n)

  const reversed = makePayout({
    id: 2,
    state: "reversed",
    approverId: "bob",
    dispatchAttempts: 1,
    statusInquiryAttempts: 1,
    providerReceipt: {
      provider: "mtn_momo",
      providerReference: "payout-10-1-uuid",
      financialTransactionId: "FIN-REV-2",
      rawStatus: "REVERSED",
      amountMinor: 250_000n,
      currencyCode: "RWF",
      failureReason: "Reversed after timeout",
    },
    ledgerEntry: { entryId: 1002, entryRef: "JE-PAYOUT-2", signedAmountMinor: 250_000n, currencyCode: "RWF" },
    compensatingEntry: { entryId: 1003, entryRef: "JE-PAYOUT-COMP-2", signedAmountMinor: -250_000n, currencyCode: "RWF" },
  })
  const reversedLinkage = verifyPayoutAccountingLinkage(reversed)
  assert.equal(reversedLinkage.verified, true)
  assert.equal(reversedLinkage.netLedgerImpactMinor, 0n)

  const summary = summarizePayoutOperations([completed, reversed], 10, "RWF", 1_750_000_000_000)
  assert.equal(summary.completed, 1)
  assert.equal(summary.failedOrReversed, 1)
  // Reversed payout does not consume remaining daily limit.
  assert.equal(computeDailyUsedMinor([completed, reversed], 10, "RWF", 1_750_000_000_000), 250_000n)
})
