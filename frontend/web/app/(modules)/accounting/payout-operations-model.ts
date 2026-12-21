/**
 * PAY-04: Outbound payout governance model — independent approval (SoD),
 * per-transaction and daily minor-unit limits, beneficiary review verification,
 * distinctness from ledger refund recording, timeout -> status inquiry routing,
 * and linked provider receipt + ledger + compensating entry verification.
 *
 * Pure integer `bigint` minor-unit math. Zero `Record<string, unknown>`.
 */

import {
  DEFAULT_PROVIDER_CAPABILITIES,
  findProviderCapability,
  validateProviderOperation,
  type MobileMoneyProviderCode,
  type ProviderCapabilityDescriptor,
} from "./provider-capabilities"

export type OutboundMovementKind = "external_payout" | "ledger_refund_recording"

export type BeneficiaryReviewStatus = "pending_review" | "verified" | "suspended" | "rejected"

export type PayoutState =
  | "pending_approval"
  | "approved"
  | "denied"
  | "revoked"
  | "dispatching"
  | "status_inquiry_required"
  | "completed"
  | "failed"
  | "reversed"

export interface BeneficiaryRecordView {
  readonly beneficiaryId: string
  readonly companyId: number
  readonly displayName: string
  readonly provider: MobileMoneyProviderCode
  readonly market: string
  readonly currencyCode: string
  readonly destinationMasked: string
  readonly reviewStatus: BeneficiaryReviewStatus
  readonly reviewedBy: string | null
}

export interface PayoutLimitPolicyView {
  readonly companyId: number
  readonly currencyCode: string
  readonly perTransactionLimitMinor: bigint
  readonly dailyLimitMinor: bigint
}

export interface PayoutProviderReceiptView {
  readonly provider: MobileMoneyProviderCode
  readonly providerReference: string
  readonly financialTransactionId: string | null
  readonly rawStatus: string
  readonly amountMinor: bigint
  readonly currencyCode: string
  readonly failureReason: string | null
}

export interface PayoutLedgerLinkView {
  readonly entryId: number
  readonly entryRef: string
  readonly signedAmountMinor: bigint
  readonly currencyCode: string
}

export interface PayoutRecordView {
  readonly id: number
  readonly companyId: number
  readonly movementKind: OutboundMovementKind
  readonly provider: MobileMoneyProviderCode
  readonly market: string
  readonly currencyCode: string
  readonly sandbox: boolean
  readonly amountMinor: bigint
  readonly beneficiaryId: string
  readonly beneficiaryDisplayName: string
  readonly beneficiaryDestinationMasked: string
  readonly providerReference: string
  readonly memo: string
  readonly requesterId: string
  readonly approverId: string | null
  readonly deniedBy: string | null
  readonly revokedBy: string | null
  readonly decisionReason: string | null
  readonly state: PayoutState
  readonly dispatchAttempts: number
  readonly statusInquiryAttempts: number
  readonly providerReceipt: PayoutProviderReceiptView | null
  readonly ledgerEntry: PayoutLedgerLinkView | null
  readonly compensatingEntry: PayoutLedgerLinkView | null
  readonly createdAtMs: number
}

export interface GuardDecision {
  readonly allowed: boolean
  readonly code: string
  readonly reason: string
}

export interface PayoutAccountingLinkageResult {
  readonly verified: boolean
  readonly netLedgerImpactMinor: bigint
  readonly hasProviderReceipt: boolean
  readonly hasLedgerEntry: boolean
  readonly hasCompensatingEntry: boolean
  readonly reason: string
}

export interface PayoutQueueSummary {
  readonly total: number
  readonly pendingApproval: number
  readonly approvedReadyToDispatch: number
  readonly statusInquiryRequired: number
  readonly completed: number
  readonly failedOrReversed: number
  readonly deniedOrRevoked: number
  readonly dailyUsedMinor: bigint
}

const MILLIS_PER_DAY = 86_400_000

export function payoutConsumesDailyLimit(state: PayoutState): boolean {
  return (
    state === "pending_approval" ||
    state === "approved" ||
    state === "dispatching" ||
    state === "status_inquiry_required" ||
    state === "completed"
  )
}

export function computeDailyUsedMinor(
  payouts: readonly PayoutRecordView[],
  companyId: number,
  currencyCode: string,
  nowMs: number,
): bigint {
  const utcDay = Math.floor(nowMs / MILLIS_PER_DAY)
  const currency = currencyCode.trim().toUpperCase()
  let used = 0n
  for (const payout of payouts) {
    if (
      payout.companyId === companyId &&
      payout.currencyCode.toUpperCase() === currency &&
      payoutConsumesDailyLimit(payout.state) &&
      Math.floor(payout.createdAtMs / MILLIS_PER_DAY) === utcDay
    ) {
      used += payout.amountMinor
    }
  }
  return used
}

/**
 * Fail-closed creation guard: blocks refund-recording confusion, unverified beneficiaries,
 * missing/exceeded limits, and unsupported provider payout rails.
 */
export function evaluatePayoutCreationGuard(params: {
  readonly movementKind: OutboundMovementKind
  readonly provider: MobileMoneyProviderCode
  readonly market: string
  readonly currencyCode: string
  readonly sandbox: boolean
  readonly amountMinor: bigint
  readonly beneficiary: BeneficiaryRecordView | null
  readonly limitPolicy: PayoutLimitPolicyView | null
  readonly dailyUsedMinor: bigint
  readonly catalog?: readonly ProviderCapabilityDescriptor[]
  readonly liveFieldTestRecorded?: boolean
}): GuardDecision {
  if (params.movementKind !== "external_payout") {
    return {
      allowed: false,
      code: "refund_recording_cannot_dispatch",
      reason: "Ledger refund recording never sends external money. Use an External Payout request instead.",
    }
  }
  if (params.amountMinor <= 0n) {
    return {
      allowed: false,
      code: "invalid_amount",
      reason: "Payout amount must be strictly positive.",
    }
  }
  const descriptor = findProviderCapability(params.provider, params.catalog ?? DEFAULT_PROVIDER_CAPABILITIES)
  if (!descriptor) {
    return {
      allowed: false,
      code: "provider_unsupported",
      reason: `Unsupported payment provider '${params.provider}'.`,
    }
  }
  const opCheck = validateProviderOperation(descriptor, {
    market: params.market,
    currency: params.currencyCode,
    operation: params.sandbox ? "payout_sandbox" : "payout_live",
    liveFieldTestRecorded: params.liveFieldTestRecorded,
  })
  if (!opCheck.ok) {
    return {
      allowed: false,
      code: opCheck.code,
      reason: opCheck.message,
    }
  }
  if (!params.beneficiary) {
    return {
      allowed: false,
      code: "beneficiary_missing",
      reason: "Select a verified beneficiary from the company allowlist.",
    }
  }
  if (params.beneficiary.reviewStatus !== "verified") {
    return {
      allowed: false,
      code: "beneficiary_not_verified",
      reason: `Beneficiary '${params.beneficiary.displayName}' is '${params.beneficiary.reviewStatus}' and cannot receive payouts until verified.`,
    }
  }
  if (
    params.beneficiary.provider !== params.provider ||
    params.beneficiary.market.toUpperCase() !== params.market.trim().toUpperCase() ||
    params.beneficiary.currencyCode.toUpperCase() !== params.currencyCode.trim().toUpperCase()
  ) {
    return {
      allowed: false,
      code: "beneficiary_scope_mismatch",
      reason: "Beneficiary provider, market, and currency must match the payout request.",
    }
  }
  if (!params.limitPolicy) {
    return {
      allowed: false,
      code: "limit_policy_missing",
      reason: `Configure per-transaction and daily payout limits for ${params.currencyCode.toUpperCase()} before requesting payouts.`,
    }
  }
  if (params.amountMinor > params.limitPolicy.perTransactionLimitMinor) {
    return {
      allowed: false,
      code: "per_transaction_limit_exceeded",
      reason: `Amount exceeds per-transaction limit (${params.limitPolicy.perTransactionLimitMinor.toString()} minor units).`,
    }
  }
  if (params.dailyUsedMinor + params.amountMinor > params.limitPolicy.dailyLimitMinor) {
    return {
      allowed: false,
      code: "daily_limit_exceeded",
      reason: `Amount exceeds remaining daily payout limit (${(params.limitPolicy.dailyLimitMinor - params.dailyUsedMinor).toString()} minor units remaining).`,
    }
  }
  return {
    allowed: true,
    code: "ok",
    reason: "Payout satisfies beneficiary verification, provider capability, and limit checks.",
  }
}

/**
 * Independent approval guard (SoD): requester can NEVER self-approve.
 */
export function evaluatePayoutApprovalGuard(params: {
  readonly payout: PayoutRecordView
  readonly currentActorId: string
  readonly hasApprovalPermission: boolean
}): GuardDecision {
  if (params.payout.state !== "pending_approval") {
    return {
      allowed: false,
      code: "invalid_state",
      reason: `Payout is '${params.payout.state}' and cannot be approved.`,
    }
  }
  if (!params.hasApprovalPermission) {
    return {
      allowed: false,
      code: "approver_unauthorized",
      reason: "Your role does not have payout approval permission.",
    }
  }
  const actor = params.currentActorId.trim().toLowerCase()
  const requester = params.payout.requesterId.trim().toLowerCase()
  if (!actor || actor === requester) {
    return {
      allowed: false,
      code: "self_approval_forbidden",
      reason: "Separation of duties: the requester cannot self-approve this payout. A distinct authorized approver is required.",
    }
  }
  return {
    allowed: true,
    code: "ok",
    reason: "Eligible for independent approval.",
  }
}

/**
 * Execution & recovery guard: never allows blind retry while `status_inquiry_required`,
 * never dispatches denied/revoked/completed/failed payouts.
 */
export function evaluatePayoutDispatchGuard(payout: PayoutRecordView): {
  readonly canExecute: boolean
  readonly canRunStatusInquiry: boolean
  readonly reason: string
} {
  if (payout.movementKind !== "external_payout") {
    return {
      canExecute: false,
      canRunStatusInquiry: false,
      reason: "Ledger refund recording cannot be dispatched to a payment rail.",
    }
  }
  if (payout.state === "status_inquiry_required") {
    return {
      canExecute: false,
      canRunStatusInquiry: true,
      reason: "Dispatch timed out or is pending confirmation. Blind retry is blocked; run deterministic Status Inquiry instead.",
    }
  }
  if (payout.state === "dispatching") {
    return {
      canExecute: false,
      canRunStatusInquiry: true,
      reason: "Dispatch is already in flight. Run Status Inquiry instead of sending again.",
    }
  }
  if (payout.state === "approved") {
    if (!payout.approverId || payout.approverId.trim().toLowerCase() === payout.requesterId.trim().toLowerCase()) {
      return {
        canExecute: false,
        canRunStatusInquiry: false,
        reason: "Missing distinct independent approver.",
      }
    }
    return {
      canExecute: true,
      canRunStatusInquiry: false,
      reason: "Approved by an independent approver and ready for single dispatch.",
    }
  }
  return {
    canExecute: false,
    canRunStatusInquiry: false,
    reason: `Payout in state '${payout.state}' cannot be dispatched.`,
  }
}

/**
 * Verify provider receipt, ledger entry, and compensating entry linkage.
 */
export function verifyPayoutAccountingLinkage(payout: PayoutRecordView): PayoutAccountingLinkageResult {
  const hasReceipt = payout.providerReceipt !== null
  const hasLedger = payout.ledgerEntry !== null
  const hasComp = payout.compensatingEntry !== null
  const netImpact = (payout.ledgerEntry?.signedAmountMinor ?? 0n) + (payout.compensatingEntry?.signedAmountMinor ?? 0n)

  if (payout.state === "completed") {
    const receiptMatches =
      payout.providerReceipt !== null &&
      payout.providerReceipt.providerReference === payout.providerReference &&
      payout.providerReceipt.amountMinor === payout.amountMinor &&
      payout.providerReceipt.currencyCode.toUpperCase() === payout.currencyCode.toUpperCase()
    const ledgerMatches =
      payout.ledgerEntry !== null &&
      payout.ledgerEntry.signedAmountMinor === payout.amountMinor &&
      payout.ledgerEntry.currencyCode.toUpperCase() === payout.currencyCode.toUpperCase()
    const verified = receiptMatches && ledgerMatches && !hasComp && netImpact === payout.amountMinor
    return {
      verified,
      netLedgerImpactMinor: netImpact,
      hasProviderReceipt: hasReceipt,
      hasLedgerEntry: hasLedger,
      hasCompensatingEntry: hasComp,
      reason: verified
        ? "Provider receipt and outbound ledger entry are linked and balanced."
        : "Completed payout is missing a matching provider receipt or ledger entry.",
    }
  }

  if (payout.state === "failed" || payout.state === "reversed") {
    const receiptLinked =
      payout.providerReceipt !== null &&
      payout.providerReceipt.providerReference === payout.providerReference
    const balanced = hasLedger ? hasComp && netImpact === 0n : !hasComp && netImpact === 0n
    const verified = receiptLinked && balanced
    return {
      verified,
      netLedgerImpactMinor: netImpact,
      hasProviderReceipt: hasReceipt,
      hasLedgerEntry: hasLedger,
      hasCompensatingEntry: hasComp,
      reason: verified
        ? "Failure/reversal receipt linked with compensating ledger entry (net zero)."
        : "Failed/reversed payout missing provider receipt or compensating entry balance.",
    }
  }

  if (
    payout.state === "pending_approval" ||
    payout.state === "approved" ||
    payout.state === "denied" ||
    payout.state === "revoked"
  ) {
    const verified = !hasReceipt && !hasLedger && !hasComp && netImpact === 0n
    return {
      verified,
      netLedgerImpactMinor: netImpact,
      hasProviderReceipt: hasReceipt,
      hasLedgerEntry: hasLedger,
      hasCompensatingEntry: hasComp,
      reason: verified
        ? "No external money movement recorded."
        : "Unexpected ledger or provider receipt on non-dispatched payout.",
    }
  }

  return {
    verified: hasLedger && !hasComp,
    netLedgerImpactMinor: netImpact,
    hasProviderReceipt: hasReceipt,
    hasLedgerEntry: hasLedger,
    hasCompensatingEntry: hasComp,
    reason: "Awaiting deterministic provider status inquiry confirmation.",
  }
}

export function summarizePayoutOperations(
  payouts: readonly PayoutRecordView[],
  companyId: number,
  currencyCode: string,
  nowMs: number,
): PayoutQueueSummary {
  let pendingApproval = 0
  let approvedReadyToDispatch = 0
  let statusInquiryRequired = 0
  let completed = 0
  let failedOrReversed = 0
  let deniedOrRevoked = 0

  for (const payout of payouts) {
    switch (payout.state) {
      case "pending_approval":
        pendingApproval += 1
        break
      case "approved":
        approvedReadyToDispatch += 1
        break
      case "dispatching":
      case "status_inquiry_required":
        statusInquiryRequired += 1
        break
      case "completed":
        completed += 1
        break
      case "failed":
      case "reversed":
        failedOrReversed += 1
        break
      case "denied":
      case "revoked":
        deniedOrRevoked += 1
        break
    }
  }

  return {
    total: payouts.length,
    pendingApproval,
    approvedReadyToDispatch,
    statusInquiryRequired,
    completed,
    failedOrReversed,
    deniedOrRevoked,
    dailyUsedMinor: computeDailyUsedMinor(payouts, companyId, currencyCode, nowMs),
  }
}
