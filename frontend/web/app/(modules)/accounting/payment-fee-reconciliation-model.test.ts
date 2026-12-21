import assert from "node:assert/strict"
import test from "node:test"

import {
  buildPaymentFeeMetadata,
  buildUnifiedReconciliationQueue,
  canonicalProviderReference,
  detectCrossChannelDuplicate,
  evaluateLinkedFeeReversal,
  evaluateLiveCollectionReadiness,
  evaluatePaymentFeePosting,
  feePolicyToBearerTag,
  parseFeeBearerPolicy,
  reconcileProviderSettlementEvidence,
  type ChannelPaymentSnapshot,
} from "./payment-fee-reconciliation-model"

const CASH_ACCOUNT = 1001n
const AR_ACCOUNT = 1200n
const FEE_EXPENSE = 6100n
const FEE_RECOVERY = 4200n
const FEE_CLEARING = 2150n

test("PAY-01: merchant-borne fee of 2 on 100 debits cash 98 and fees 2, credits receivables 100", () => {
  const result = evaluatePaymentFeePosting({
    direction: "Inbound",
    grossExternalAmount: 100,
    settlementAmount: 100,
    netAccountAmount: 98,
    liquidityAccountId: CASH_ACCOUNT,
    receivableOrPayableAccountId: AR_ACCOUNT,
    decimals: 2,
    fees: [
      {
        feeId: 1n,
        policy: "merchant_borne",
        amount: 2,
        feeAccountId: FEE_EXPENSE,
      },
    ],
  })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.grossMinor, 10_000n)
  assert.equal(result.plan.settlementMinor, 10_000n)
  assert.equal(result.plan.netMinor, 9_800n)
  assert.equal(result.plan.merchantFeeMinor, 200n)
  assert.equal(result.plan.separateFeeMove, null)
  assert.deepEqual(
    result.plan.collectionLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]),
    [
      [CASH_ACCOUNT, 9_800n, 0n],
      [FEE_EXPENSE, 200n, 0n],
      [AR_ACCOUNT, 0n, 10_000n],
    ],
  )
})

test("PAY-01: customer-borne fee of 2 on 100 debits cash 102, credits receivables 100 and fee recovery 2", () => {
  const result = evaluatePaymentFeePosting({
    direction: "Inbound",
    grossExternalAmount: 102,
    settlementAmount: 100,
    netAccountAmount: 102,
    liquidityAccountId: CASH_ACCOUNT,
    receivableOrPayableAccountId: AR_ACCOUNT,
    decimals: 2,
    fees: [
      {
        feeId: 2n,
        policy: "customer_borne",
        amount: 2,
        feeAccountId: FEE_RECOVERY,
      },
    ],
  })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.plan.grossMinor, 10_200n)
  assert.equal(result.plan.netMinor, 10_200n)
  assert.equal(result.plan.customerFeeMinor, 200n)
  assert.deepEqual(
    result.plan.collectionLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]),
    [
      [CASH_ACCOUNT, 10_200n, 0n],
      [AR_ACCOUNT, 0n, 10_000n],
      [FEE_RECOVERY, 0n, 200n],
    ],
  )
})

test("PAY-01: separately charged fee keeps gross collection 100 and links separate fee settlement entry", () => {
  const result = evaluatePaymentFeePosting({
    direction: "Inbound",
    grossExternalAmount: 100,
    settlementAmount: 100,
    netAccountAmount: 100,
    liquidityAccountId: CASH_ACCOUNT,
    receivableOrPayableAccountId: AR_ACCOUNT,
    defaultFeeClearingAccountId: FEE_CLEARING,
    decimals: 2,
    fees: [
      {
        feeId: 3n,
        policy: "separately_charged",
        amount: 2,
        feeAccountId: FEE_EXPENSE,
      },
    ],
  })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(
    result.plan.collectionLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]),
    [
      [CASH_ACCOUNT, 10_000n, 0n],
      [AR_ACCOUNT, 0n, 10_000n],
    ],
  )
  assert.ok(result.plan.separateFeeMove)
  assert.deepEqual(
    result.plan.separateFeeMove.lines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]),
    [
      [FEE_EXPENSE, 200n, 0n],
      [FEE_CLEARING, 0n, 200n],
    ],
  )

  const rev = evaluateLinkedFeeReversal(result.plan, false)
  assert.equal(rev.ok, true)
  if (!rev.ok) return
  assert.equal(rev.preview.collectionReversalLines.length, 2)
  assert.equal(rev.preview.separateFeeReversalLines.length, 2)

  // Exact-once reversal guard blocks double reversal.
  const doubleRev = evaluateLinkedFeeReversal(result.plan, true)
  assert.equal(doubleRev.ok, false)
})

test("PAY-01: fails closed on incomplete accounts, negative fees, fee >= gross, and contradictory totals", () => {
  const base = {
    direction: "Inbound" as const,
    grossExternalAmount: 100,
    settlementAmount: 100,
    netAccountAmount: 98,
    liquidityAccountId: CASH_ACCOUNT,
    receivableOrPayableAccountId: AR_ACCOUNT,
    decimals: 2,
    fees: [{ feeId: 1n, policy: "merchant_borne" as const, amount: 2, feeAccountId: FEE_EXPENSE }],
  }
  assert.equal(evaluatePaymentFeePosting({ ...base, liquidityAccountId: null }).ok, false)
  assert.equal(evaluatePaymentFeePosting({ ...base, receivableOrPayableAccountId: null }).ok, false)
  assert.equal(
    evaluatePaymentFeePosting({
      ...base,
      fees: [{ feeId: 1n, policy: "merchant_borne", amount: 2, feeAccountId: null }],
    }).ok,
    false,
  )
  assert.equal(
    evaluatePaymentFeePosting({
      ...base,
      fees: [{ feeId: 1n, policy: "merchant_borne", amount: -1, feeAccountId: FEE_EXPENSE }],
    }).ok,
    false,
  )
  assert.equal(
    evaluatePaymentFeePosting({
      ...base,
      netAccountAmount: 0,
      fees: [{ feeId: 1n, policy: "merchant_borne", amount: 100, feeAccountId: FEE_EXPENSE }],
    }).ok,
    false,
  )
  assert.equal(evaluatePaymentFeePosting({ ...base, netAccountAmount: 95 }).ok, false)

  const sepMeta = buildPaymentFeeMetadata("separately_charged", FEE_CLEARING)
  assert.equal(parseFeeBearerPolicy("Company", sepMeta), "separately_charged")
  assert.equal(feePolicyToBearerTag("customer_borne"), "Customer")
  assert.equal(feePolicyToBearerTag("merchant_borne"), "Company")
})

test("PAY-03: manual payment and statement import replays after MoMo success are blocked across channels", () => {
  const momoSuccess: ChannelPaymentSnapshot = {
    channel: "mobile_money_intent",
    recordId: "42",
    companyId: 1n,
    currencyCode: "RWF",
    direction: "inbound",
    grossMinor: 10_000n,
    feeMinor: 0n,
    netMinor: 10_000n,
    occurredAtMs: 1_735_689_600_000,
    counterpartyKey: "partner:55",
    idempotencyKey: "uuid-42",
    providerReferences: ["uuid-42", "MTN-FIN-998877"],
    state: "Confirmed",
    claimsCash: true,
  }

  assert.equal(canonicalProviderReference(" mtn_fin-998877 "), "mtnfin998877")

  const manualDup = detectCrossChannelDuplicate(
    {
      channel: "manual_payment",
      companyId: 1n,
      currencyCode: "RWF",
      direction: "inbound",
      amountMinor: 10_000n,
      occurredAtMs: 1_735_689_700_000,
      counterpartyKey: "partner:55",
      idempotencyKey: "manual-1",
      providerReferences: ["mtn fin 998877"],
    },
    [momoSuccess],
  )
  assert.ok(manualDup)
  assert.equal(manualDup.matchKind, "provider_reference")
  assert.equal(manualDup.existingChannel, "mobile_money_intent")

  const stmtDup = detectCrossChannelDuplicate(
    {
      channel: "bank_statement_import",
      companyId: 1n,
      currencyCode: "RWF",
      direction: "inbound",
      amountMinor: 10_000n,
      occurredAtMs: 1_735_689_800_000,
      counterpartyKey: null,
      idempotencyKey: "csv-1",
      providerReferences: ["MTN-FIN-998877"],
    },
    [momoSuccess],
  )
  assert.ok(stmtDup)
  assert.equal(stmtDup.matchKind, "provider_reference")
})

test("PAY-03: reconciles gross/fee/net against provider evidence, queues uncertain outcomes, and gates live mode", () => {
  const matched = reconcileProviderSettlementEvidence(
    { currencyCode: "RWF", grossMinor: 10_000n, feeMinor: 200n, netMinor: 9_800n },
    {
      providerReference: "ref-1",
      financialTransactionId: "FIN-1",
      currencyCode: "RWF",
      grossMinor: 10_000n,
      feeMinor: 200n,
      netMinor: 9_800n,
      bearerPolicy: "merchant_borne",
      status: "confirmed",
    },
  )
  assert.equal(matched.matched, true)
  assert.equal(matched.autoPostBlocked, false)

  const diff = reconcileProviderSettlementEvidence(
    { currencyCode: "RWF", grossMinor: 10_000n, feeMinor: 200n, netMinor: 9_800n },
    {
      providerReference: "ref-1",
      financialTransactionId: "FIN-1",
      currencyCode: "RWF",
      grossMinor: 10_000n,
      feeMinor: 250n,
      netMinor: 9_750n,
      bearerPolicy: "merchant_borne",
      status: "confirmed",
    },
  )
  assert.equal(diff.matched, false)
  assert.equal(diff.category, "settlement_difference")
  assert.equal(diff.feeDiffMinor, 50n)
  assert.equal(diff.netDiffMinor, -50n)
  assert.equal(diff.autoPostBlocked, true)

  const nowMs = 1_735_700_000_000
  const queue = buildUnifiedReconciliationQueue({
    nowMs,
    records: [
      {
        channel: "mobile_money_intent",
        recordId: "101",
        companyId: 1n,
        currencyCode: "RWF",
        direction: "inbound",
        grossMinor: 5_000n,
        feeMinor: 0n,
        netMinor: 5_000n,
        occurredAtMs: nowMs - 20 * 60 * 1000,
        counterpartyKey: "partner:9",
        idempotencyKey: "uuid-101",
        providerReferences: ["uuid-101"],
        state: "Unknown",
        claimsCash: true,
        failureReason: "provider timeout",
      },
    ],
  })
  assert.equal(queue.summary.uncertainOutcomes, 1)
  assert.equal(queue.summary.autoPostBlockedCount, 1)

  // Live activation is gated off by default.
  assert.equal(
    evaluateLiveCollectionReadiness({
      environment: "live",
      liveCollectionFlagEnabled: false,
      connectionHealthy: true,
      evidence: {
        approvalReference: "CAB-101",
        approvedBy: "cfo@lumiere.rw",
        sandboxVerified: true,
        evidenceReference: "runbook-101",
      },
    }).allowed,
    false,
  )
  assert.equal(
    evaluateLiveCollectionReadiness({
      environment: "live",
      liveCollectionFlagEnabled: true,
      connectionHealthy: true,
      evidence: {
        approvalReference: "CAB-101",
        approvedBy: "cfo@lumiere.rw",
        sandboxVerified: true,
        evidenceReference: "runbook-101",
      },
    }).allowed,
    true,
  )
})
