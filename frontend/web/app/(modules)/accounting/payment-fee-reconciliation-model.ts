/**
 * Pure frontend domain models for:
 * - PAY-01: Payment fee-bearer ledger posting (`merchant_borne`, `customer_borne`,
 *   `separately_charged`) and exact-once linked reversal previews.
 * - PAY-03: Unified cross-channel duplicate detection (MoMo intents, manual payments,
 *   bank statement imports), provider gross/fee/net evidence reconciliation,
 *   uncertain-outcome queue classification, and controlled live activation readiness.
 *
 * Uses exact `bigint` minor-unit arithmetic and zero `Record<string, unknown>`.
 */

export type FeeBearerPolicy = "merchant_borne" | "customer_borne" | "separately_charged"
export type PaymentDirectionTag = "Inbound" | "Outbound"
export type PaymentChannel = "mobile_money_intent" | "manual_payment" | "bank_statement_import"
export type DuplicateMatchKind = "provider_reference" | "idempotency_key" | "amount_date_counterparty"
export type ReconciliationQueueCategory =
  | "uncertain_outcome"
  | "settlement_difference"
  | "duplicate_conflict"
export type ProviderOutcomeStatus =
  | "confirmed"
  | "pending"
  | "timeout"
  | "unknown"
  | "unverified_callback"
  | "failed"

const MILLIS_PER_DAY = 86_400_000

export function unwrapTaggedValue(value: unknown): string {
  if (typeof value === "string") return value.trim()
  if (value && typeof value === "object") {
    if ("tag" in value && typeof value.tag === "string") return value.tag.trim()
    if ("some" in value) return unwrapTaggedValue(value.some)
    if ("Some" in value) return unwrapTaggedValue(value.Some)
    const keys = Object.keys(value)
    if (keys.length === 1) return keys[0]
  }
  return ""
}

export function unwrapOptionalString(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed === "" ? null : trimmed
  }
  if (typeof value === "number" || typeof value === "bigint") return String(value)
  if (typeof value === "object") {
    if ("some" in value && value.some != null) return unwrapOptionalString(value.some)
    if ("Some" in value && value.Some != null) return unwrapOptionalString(value.Some)
  }
  return null
}

export function toMinorUnits(value: number | string, decimals: number): bigint | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) return null
  const raw = typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(decimals) : "") : value.trim()
  if (raw === "") return null
  const negative = raw.startsWith("-")
  const unsigned = negative ? raw.slice(1) : raw.startsWith("+") ? raw.slice(1) : raw
  const parts = unsigned.split(".")
  if (parts.length > 2) return null
  const intPart = parts[0] ?? ""
  const fracRaw = parts[1] ?? ""
  if (!/^\d+$/.test(intPart) || (fracRaw !== "" && !/^\d+$/.test(fracRaw))) return null
  const trimmedFrac = fracRaw.replace(/0+$/, "")
  if (trimmedFrac.length > decimals) return null
  const paddedFrac = trimmedFrac.padEnd(decimals, "0")
  const combined = BigInt(intPart) * 10n ** BigInt(decimals) + (paddedFrac === "" ? 0n : BigInt(paddedFrac))
  return negative ? -combined : combined
}

export function formatMinorUnits(minor: bigint, decimals: number): string {
  const negative = minor < 0n
  const abs = negative ? -minor : minor
  if (decimals <= 0) return `${negative ? "-" : ""}${abs.toString()}`
  const scale = 10n ** BigInt(decimals)
  const whole = abs / scale
  const frac = (abs % scale).toString().padStart(decimals, "0")
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`
}

// ── PAY-01: Fee-bearer posting & exact-once reversal ──────────────────────────

export function parseFeeBearerPolicy(bearer: unknown, metadata: unknown): FeeBearerPolicy {
  const metaText = unwrapOptionalString(metadata)
  if (metaText) {
    try {
      const parsed: unknown = JSON.parse(metaText)
      if (parsed && typeof parsed === "object") {
        const policyRaw =
          ("feeBearerPolicy" in parsed && typeof parsed.feeBearerPolicy === "string"
            ? parsed.feeBearerPolicy
            : "fee_bearer_policy" in parsed && typeof parsed.fee_bearer_policy === "string"
              ? parsed.fee_bearer_policy
              : "")
            .trim()
            .toLowerCase()
        if (policyRaw === "merchant_borne") return "merchant_borne"
        if (policyRaw === "customer_borne") return "customer_borne"
        if (policyRaw === "separately_charged") return "separately_charged"
        const sepFlag =
          ("separatelyCharged" in parsed && parsed.separatelyCharged === true) ||
          ("separately_charged" in parsed && parsed.separately_charged === true)
        if (sepFlag) return "separately_charged"
      }
    } catch {
      // Fall through to bearer enum tag.
    }
  }
  const tag = unwrapTaggedValue(bearer).toLowerCase()
  if (tag === "customer" || tag === "supplier") return "customer_borne"
  return "merchant_borne"
}

export function feePolicyToBearerTag(policy: FeeBearerPolicy): "Company" | "Customer" {
  return policy === "customer_borne" ? "Customer" : "Company"
}

export function buildPaymentFeeMetadata(
  policy: FeeBearerPolicy,
  settlementAccountId?: bigint | null,
): string {
  const payload: {
    feeBearerPolicy: FeeBearerPolicy
    separatelyCharged: boolean
    settlementAccountId?: number
  } = {
    feeBearerPolicy: policy,
    separatelyCharged: policy === "separately_charged",
  }
  if (policy === "separately_charged" && settlementAccountId != null && settlementAccountId > 0n) {
    payload.settlementAccountId = Number(settlementAccountId)
  }
  return JSON.stringify(payload)
}

export interface FeeLineSpec {
  readonly feeId: bigint
  readonly policy: FeeBearerPolicy
  readonly amount: number
  readonly taxAmount?: number
  readonly feeAccountId: bigint | null
  readonly taxAccountId?: bigint | null
  readonly settlementOffsetAccountId?: bigint | null
}

export interface PaymentFeePostingInput {
  readonly direction: PaymentDirectionTag
  readonly grossExternalAmount: number
  readonly settlementAmount: number
  readonly netAccountAmount: number
  readonly liquidityAccountId: bigint | null
  readonly receivableOrPayableAccountId: bigint | null
  readonly defaultFeeClearingAccountId?: bigint | null
  readonly decimals: number
  readonly fees: readonly FeeLineSpec[]
}

export interface PlannedLedgerLine {
  readonly accountId: bigint
  readonly role:
    | "cash_liquidity"
    | "receivable_payable_clearing"
    | "fee_expense"
    | "fee_recovery"
    | "fee_tax"
    | "separate_fee_offset"
  readonly label: string
  readonly debitMinor: bigint
  readonly creditMinor: bigint
}

export interface PlannedSeparateFeeMove {
  readonly feeIds: readonly bigint[]
  readonly totalMinor: bigint
  readonly lines: readonly PlannedLedgerLine[]
}

export interface EvaluatedFeePostingPlan {
  readonly decimals: number
  readonly grossMinor: bigint
  readonly settlementMinor: bigint
  readonly netMinor: bigint
  readonly merchantFeeMinor: bigint
  readonly customerFeeMinor: bigint
  readonly separateFeeMinor: bigint
  readonly collectionTotalMinor: bigint
  readonly collectionLines: readonly PlannedLedgerLine[]
  readonly separateFeeMove: PlannedSeparateFeeMove | null
}

export type PaymentFeePostingResult =
  | { readonly ok: true; readonly plan: EvaluatedFeePostingPlan }
  | { readonly ok: false; readonly message: string }

function assertBalancedLines(lines: readonly PlannedLedgerLine[], label: string): bigint | null {
  if (lines.length < 2) return null
  let debit = 0n
  let credit = 0n
  for (const line of lines) {
    if (line.accountId <= 0n || line.debitMinor < 0n || line.creditMinor < 0n) return null
    if ((line.debitMinor === 0n) === (line.creditMinor === 0n)) return null
    debit += line.debitMinor
    credit += line.creditMinor
  }
  if (debit <= 0n || debit !== credit) return null
  return label ? debit : debit
}

export function evaluatePaymentFeePosting(input: PaymentFeePostingInput): PaymentFeePostingResult {
  if (input.liquidityAccountId == null || input.liquidityAccountId <= 0n) {
    return { ok: false, message: "Cash/liquidity account is required for payment posting." }
  }
  if (input.receivableOrPayableAccountId == null || input.receivableOrPayableAccountId <= 0n) {
    return { ok: false, message: "Receivable/payable account is required for payment posting." }
  }
  if (input.liquidityAccountId === input.receivableOrPayableAccountId) {
    return { ok: false, message: "Cash and receivable/payable accounts must be distinct." }
  }

  const grossMinor = toMinorUnits(input.grossExternalAmount, input.decimals)
  const settlementMinor = toMinorUnits(input.settlementAmount, input.decimals)
  const netMinor = toMinorUnits(input.netAccountAmount, input.decimals)
  if (grossMinor == null || settlementMinor == null || netMinor == null) {
    return { ok: false, message: "Amounts must be exact at currency precision." }
  }
  if (grossMinor <= 0n || settlementMinor <= 0n || netMinor <= 0n) {
    return { ok: false, message: "Gross, settlement, and net amounts must be strictly positive." }
  }

  let merchantFeeMinor = 0n
  let customerFeeMinor = 0n
  let separateFeeMinor = 0n
  const merchantLines: PlannedLedgerLine[] = []
  const customerLines: PlannedLedgerLine[] = []
  const separateLines: PlannedLedgerLine[] = []
  const separateFeeIds: bigint[] = []
  const separateOffsetByAcct = new Map<string, { accountId: bigint; total: bigint }>()

  for (const fee of input.fees) {
    const taxAmount = fee.taxAmount ?? 0
    if (fee.amount < 0 || taxAmount < 0) {
      return { ok: false, message: "Payment fee and tax amounts cannot be negative." }
    }
    const amtMinor = toMinorUnits(fee.amount, input.decimals)
    const taxMinor = toMinorUnits(taxAmount, input.decimals)
    if (amtMinor == null || taxMinor == null) {
      return { ok: false, message: "Fee amounts must be exact at currency precision." }
    }
    if (amtMinor === 0n && taxMinor === 0n) continue

    if (amtMinor > 0n) {
      if (fee.feeAccountId == null || fee.feeAccountId <= 0n) {
        return { ok: false, message: `Fee account is required for ${fee.policy} fee.` }
      }
      if (
        fee.feeAccountId === input.liquidityAccountId ||
        fee.feeAccountId === input.receivableOrPayableAccountId
      ) {
        return { ok: false, message: "Fee account must differ from cash and receivables accounts." }
      }
    }
    if (taxMinor > 0n && (fee.taxAccountId == null || fee.taxAccountId <= 0n)) {
      return { ok: false, message: "Tax account is required when fee tax is nonzero." }
    }

    const combined = amtMinor + taxMinor
    if (fee.policy === "merchant_borne") {
      merchantFeeMinor += combined
      if (amtMinor > 0n && fee.feeAccountId != null) {
        merchantLines.push({
          accountId: fee.feeAccountId,
          role: "fee_expense",
          label: "Payment fee expense",
          debitMinor: amtMinor,
          creditMinor: 0n,
        })
      }
      if (taxMinor > 0n && fee.taxAccountId != null) {
        merchantLines.push({
          accountId: fee.taxAccountId,
          role: "fee_tax",
          label: "Payment fee tax",
          debitMinor: taxMinor,
          creditMinor: 0n,
        })
      }
    } else if (fee.policy === "customer_borne") {
      customerFeeMinor += combined
      if (amtMinor > 0n && fee.feeAccountId != null) {
        customerLines.push({
          accountId: fee.feeAccountId,
          role: "fee_recovery",
          label: "Customer-borne fee recovery",
          debitMinor: 0n,
          creditMinor: amtMinor,
        })
      }
      if (taxMinor > 0n && fee.taxAccountId != null) {
        customerLines.push({
          accountId: fee.taxAccountId,
          role: "fee_tax",
          label: "Customer-borne fee tax",
          debitMinor: 0n,
          creditMinor: taxMinor,
        })
      }
    } else {
      separateFeeMinor += combined
      separateFeeIds.push(fee.feeId)
      const offsetId =
        fee.settlementOffsetAccountId && fee.settlementOffsetAccountId > 0n
          ? fee.settlementOffsetAccountId
          : input.defaultFeeClearingAccountId && input.defaultFeeClearingAccountId > 0n
            ? input.defaultFeeClearingAccountId
            : input.liquidityAccountId
      if (amtMinor > 0n && fee.feeAccountId != null) {
        if (offsetId === fee.feeAccountId) {
          return {
            ok: false,
            message: "Separate fee settlement account must differ from fee expense account.",
          }
        }
        separateLines.push({
          accountId: fee.feeAccountId,
          role: "fee_expense",
          label: "Separately charged fee expense",
          debitMinor: amtMinor,
          creditMinor: 0n,
        })
      }
      if (taxMinor > 0n && fee.taxAccountId != null) {
        separateLines.push({
          accountId: fee.taxAccountId,
          role: "fee_tax",
          label: "Separately charged fee tax",
          debitMinor: taxMinor,
          creditMinor: 0n,
        })
      }
      const key = String(offsetId)
      const prev = separateOffsetByAcct.get(key)
      separateOffsetByAcct.set(key, {
        accountId: offsetId,
        total: (prev?.total ?? 0n) + combined,
      })
    }
  }

  if (merchantFeeMinor > 0n && merchantFeeMinor >= grossMinor) {
    return { ok: false, message: "Merchant-borne fee must be strictly less than gross amount." }
  }

  const expectedGross =
    input.direction === "Inbound"
      ? settlementMinor + customerFeeMinor
      : settlementMinor + merchantFeeMinor
  const expectedNet =
    input.direction === "Inbound"
      ? expectedGross - merchantFeeMinor
      : expectedGross - customerFeeMinor

  if (grossMinor !== expectedGross || netMinor !== expectedNet) {
    return {
      ok: false,
      message: `Contradictory gross/net/fee totals (expected gross=${formatMinorUnits(expectedGross, input.decimals)}, net=${formatMinorUnits(expectedNet, input.decimals)}).`,
    }
  }

  const collectionLines: PlannedLedgerLine[] =
    input.direction === "Inbound"
      ? [
          {
            accountId: input.liquidityAccountId,
            role: "cash_liquidity",
            label: "Cash / Liquidity",
            debitMinor: netMinor,
            creditMinor: 0n,
          },
          ...merchantLines,
          {
            accountId: input.receivableOrPayableAccountId,
            role: "receivable_payable_clearing",
            label: "Accounts receivable",
            debitMinor: 0n,
            creditMinor: settlementMinor,
          },
          ...customerLines,
        ]
      : [
          {
            accountId: input.receivableOrPayableAccountId,
            role: "receivable_payable_clearing",
            label: "Accounts payable",
            debitMinor: settlementMinor,
            creditMinor: 0n,
          },
          ...merchantLines,
          {
            accountId: input.liquidityAccountId,
            role: "cash_liquidity",
            label: "Cash / Liquidity",
            debitMinor: 0n,
            creditMinor: netMinor,
          },
          ...customerLines,
        ]

  const collectionTotalMinor = assertBalancedLines(collectionLines, "collection")
  if (collectionTotalMinor == null) {
    return { ok: false, message: "Collection journal entry failed balance invariant." }
  }

  let separateFeeMove: PlannedSeparateFeeMove | null = null
  if (separateFeeMinor > 0n) {
    for (const entry of separateOffsetByAcct.values()) {
      separateLines.push({
        accountId: entry.accountId,
        role: "separate_fee_offset",
        label: "Separate fee settlement",
        debitMinor: 0n,
        creditMinor: entry.total,
      })
    }
    const sepTotal = assertBalancedLines(separateLines, "separate fee")
    if (sepTotal == null || sepTotal !== separateFeeMinor) {
      return { ok: false, message: "Separate fee journal entry failed balance invariant." }
    }
    separateFeeMove = {
      feeIds: separateFeeIds,
      totalMinor: sepTotal,
      lines: separateLines,
    }
  }

  return {
    ok: true,
    plan: {
      decimals: input.decimals,
      grossMinor,
      settlementMinor,
      netMinor,
      merchantFeeMinor,
      customerFeeMinor,
      separateFeeMinor,
      collectionTotalMinor,
      collectionLines,
      separateFeeMove,
    },
  }
}

export interface LinkedReversalPreview {
  readonly collectionReversalLines: readonly PlannedLedgerLine[]
  readonly separateFeeReversalLines: readonly PlannedLedgerLine[]
}

export type LinkedReversalResult =
  | { readonly ok: true; readonly preview: LinkedReversalPreview }
  | { readonly ok: false; readonly message: string }

export function evaluateLinkedFeeReversal(
  plan: EvaluatedFeePostingPlan,
  alreadyReversed: boolean,
): LinkedReversalResult {
  if (alreadyReversed) {
    return {
      ok: false,
      message: "Payment settlement and linked fees have already been reversed (double reversal blocked).",
    }
  }
  const mirror = (lines: readonly PlannedLedgerLine[]): PlannedLedgerLine[] =>
    lines.map((line) => ({
      ...line,
      label: `Reversal: ${line.label}`,
      debitMinor: line.creditMinor,
      creditMinor: line.debitMinor,
    }))
  return {
    ok: true,
    preview: {
      collectionReversalLines: mirror(plan.collectionLines),
      separateFeeReversalLines: plan.separateFeeMove ? mirror(plan.separateFeeMove.lines) : [],
    },
  }
}

// ── PAY-03: Unified duplicate checks, evidence reconciliation & queue ─────────

export function canonicalProviderReference(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s\-_]+/g, "")
}

export function compositePaymentFingerprint(input: {
  readonly companyId: bigint
  readonly currencyCode: string
  readonly direction: string
  readonly amountMinor: bigint
  readonly occurredAtMs: number
  readonly counterpartyKey: string
}): string {
  const utcDay = Math.floor(input.occurredAtMs / MILLIS_PER_DAY)
  return `${input.companyId}:${input.currencyCode.trim().toUpperCase()}:${input.direction.trim().toLowerCase()}:${input.amountMinor}:${utcDay}:${input.counterpartyKey.trim().toLowerCase()}`
}

export interface ChannelPaymentSnapshot {
  readonly channel: PaymentChannel
  readonly recordId: string
  readonly companyId: bigint
  readonly currencyCode: string
  readonly direction: string
  readonly grossMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
  readonly occurredAtMs: number
  readonly counterpartyKey: string | null
  readonly idempotencyKey: string | null
  readonly providerReferences: readonly string[]
  readonly state: string
  readonly claimsCash: boolean
  readonly linkedTransactionId?: string | null
  readonly failureReason?: string | null
}

export interface DuplicateCandidateSnapshot {
  readonly channel: PaymentChannel
  readonly companyId: bigint
  readonly currencyCode: string
  readonly direction: string
  readonly amountMinor: bigint
  readonly occurredAtMs: number
  readonly counterpartyKey: string | null
  readonly idempotencyKey: string | null
  readonly providerReferences: readonly string[]
  readonly originatingChannel?: PaymentChannel
  readonly originatingRecordId?: string
}

export interface DuplicateConflict {
  readonly matchKind: DuplicateMatchKind
  readonly incomingChannel: PaymentChannel
  readonly existingChannel: PaymentChannel
  readonly existingRecordId: string
  readonly matchedKey: string
  readonly reason: string
}

export function detectCrossChannelDuplicate(
  candidate: DuplicateCandidateSnapshot,
  existing: readonly ChannelPaymentSnapshot[],
): DuplicateConflict | null {
  const candRefs = candidate.providerReferences
    .map(canonicalProviderReference)
    .filter((ref) => ref.length > 0)
  const candIdem = candidate.idempotencyKey?.trim() || null
  const candFp =
    candidate.counterpartyKey && candidate.counterpartyKey.trim() !== ""
      ? compositePaymentFingerprint({
          companyId: candidate.companyId,
          currencyCode: candidate.currencyCode,
          direction: candidate.direction,
          amountMinor: candidate.amountMinor,
          occurredAtMs: candidate.occurredAtMs,
          counterpartyKey: candidate.counterpartyKey,
        })
      : null

  for (const row of existing) {
    if (!row.claimsCash || row.companyId !== candidate.companyId) continue
    if (
      candidate.originatingChannel === row.channel &&
      candidate.originatingRecordId === row.recordId
    ) {
      continue
    }
    const rowRefs = row.providerReferences
      .map(canonicalProviderReference)
      .filter((ref) => ref.length > 0)

    for (const cref of candRefs) {
      if (rowRefs.includes(cref)) {
        return {
          matchKind: "provider_reference",
          incomingChannel: candidate.channel,
          existingChannel: row.channel,
          existingRecordId: row.recordId,
          matchedKey: cref,
          reason: `Provider reference '${cref}' is already recorded by ${row.channel} #${row.recordId}.`,
        }
      }
    }

    const rowIdem = row.idempotencyKey?.trim() || null
    if (candIdem && rowIdem && candIdem === rowIdem) {
      return {
        matchKind: "idempotency_key",
        incomingChannel: candidate.channel,
        existingChannel: row.channel,
        existingRecordId: row.recordId,
        matchedKey: candIdem,
        reason: `Idempotency key '${candIdem}' already exists on ${row.channel} #${row.recordId}.`,
      }
    }

    if ((candRefs.length === 0 || rowRefs.length === 0) && candFp && row.counterpartyKey) {
      const rowFp = compositePaymentFingerprint({
        companyId: row.companyId,
        currencyCode: row.currencyCode,
        direction: row.direction,
        amountMinor: row.grossMinor,
        occurredAtMs: row.occurredAtMs,
        counterpartyKey: row.counterpartyKey,
      })
      if (candFp === rowFp) {
        return {
          matchKind: "amount_date_counterparty",
          incomingChannel: candidate.channel,
          existingChannel: row.channel,
          existingRecordId: row.recordId,
          matchedKey: candFp,
          reason: `Matching amount, date, and counterparty already recorded by ${row.channel} #${row.recordId}.`,
        }
      }
    }
  }

  return null
}

export interface ProviderSettlementEvidenceInput {
  readonly providerReference: string
  readonly financialTransactionId: string | null
  readonly currencyCode: string
  readonly grossMinor: bigint
  readonly feeMinor: bigint
  readonly netMinor: bigint
  readonly bearerPolicy: FeeBearerPolicy
  readonly status: ProviderOutcomeStatus
}

export interface ProviderEvidenceReconciliationResult {
  readonly matched: boolean
  readonly category: ReconciliationQueueCategory | null
  readonly grossDiffMinor: bigint
  readonly feeDiffMinor: bigint
  readonly netDiffMinor: bigint
  readonly autoPostBlocked: boolean
  readonly reason: string
}

export function reconcileProviderSettlementEvidence(
  internal: {
    readonly currencyCode: string
    readonly grossMinor: bigint
    readonly feeMinor: bigint
    readonly netMinor: bigint
  },
  evidence: ProviderSettlementEvidenceInput,
): ProviderEvidenceReconciliationResult {
  const grossDiffMinor = evidence.grossMinor - internal.grossMinor
  const feeDiffMinor = evidence.feeMinor - internal.feeMinor
  const netDiffMinor = evidence.netMinor - internal.netMinor

  if (
    evidence.status === "pending" ||
    evidence.status === "timeout" ||
    evidence.status === "unknown" ||
    evidence.status === "unverified_callback"
  ) {
    return {
      matched: false,
      category: "uncertain_outcome",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: `Provider status '${evidence.status}' is uncertain; routed to reconciliation queue and blocked from auto-posting.`,
    }
  }

  if (evidence.status === "failed") {
    return {
      matched: false,
      category: "uncertain_outcome",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: "Provider reported collection failure; cannot post.",
    }
  }

  if (!evidence.financialTransactionId || evidence.financialTransactionId.trim() === "") {
    return {
      matched: false,
      category: "uncertain_outcome",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: "Confirmed provider evidence is missing financialTransactionId.",
    }
  }

  if (internal.currencyCode.trim().toUpperCase() !== evidence.currencyCode.trim().toUpperCase()) {
    return {
      matched: false,
      category: "settlement_difference",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: `Currency mismatch: internal ${internal.currencyCode} vs provider ${evidence.currencyCode}.`,
    }
  }

  const expectedEvidenceNet =
    evidence.bearerPolicy === "merchant_borne"
      ? evidence.grossMinor - evidence.feeMinor
      : evidence.grossMinor
  if (
    evidence.feeMinor < 0n ||
    evidence.grossMinor <= 0n ||
    evidence.netMinor <= 0n ||
    evidence.netMinor !== expectedEvidenceNet
  ) {
    return {
      matched: false,
      category: "settlement_difference",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: "Provider settlement evidence gross/fee/net totals are internally inconsistent.",
    }
  }

  if (grossDiffMinor !== 0n || feeDiffMinor !== 0n || netDiffMinor !== 0n) {
    return {
      matched: false,
      category: "settlement_difference",
      grossDiffMinor,
      feeDiffMinor,
      netDiffMinor,
      autoPostBlocked: true,
      reason: "Gross, fee, or net amounts differ from provider evidence.",
    }
  }

  return {
    matched: true,
    category: null,
    grossDiffMinor: 0n,
    feeDiffMinor: 0n,
    netDiffMinor: 0n,
    autoPostBlocked: false,
    reason: "Gross, fee, and net match provider evidence exactly.",
  }
}

export interface UnifiedReconciliationQueueItem {
  readonly id: string
  readonly category: ReconciliationQueueCategory
  readonly channel: PaymentChannel
  readonly recordId: string
  readonly providerReference: string | null
  readonly state: string
  readonly currencyCode: string
  readonly expectedGrossMinor: bigint
  readonly expectedFeeMinor: bigint
  readonly expectedNetMinor: bigint
  readonly grossDiffMinor: bigint
  readonly feeDiffMinor: bigint
  readonly netDiffMinor: bigint
  readonly autoPostBlocked: boolean
  readonly reason: string
  readonly recommendedAction: string
}

export interface UnifiedReconciliationQueue {
  readonly items: readonly UnifiedReconciliationQueueItem[]
  readonly summary: {
    readonly totalItems: number
    readonly uncertainOutcomes: number
    readonly settlementDifferences: number
    readonly duplicateConflicts: number
    readonly autoPostBlockedCount: number
  }
}

export function buildUnifiedReconciliationQueue(input: {
  readonly records: readonly ChannelPaymentSnapshot[]
  readonly providerEvidence?: readonly ProviderSettlementEvidenceInput[]
  readonly nowMs: number
  readonly pendingStaleMs?: number
}): UnifiedReconciliationQueue {
  const pendingStaleMs = input.pendingStaleMs ?? 15 * 60 * 1000
  const items: UnifiedReconciliationQueueItem[] = []
  const seenPairs = new Set<string>()

  for (const row of input.records) {
    const lowerState = row.state.trim().toLowerCase()
    if (
      row.channel === "mobile_money_intent" &&
      (lowerState === "prepared" ||
        lowerState === "submitted" ||
        lowerState === "pending" ||
        lowerState === "unknown")
    ) {
      const ageMs = Math.max(0, input.nowMs - row.occurredAtMs)
      const isStale = ageMs >= pendingStaleMs
      items.push({
        id: `intent:${row.recordId}:uncertain`,
        category: "uncertain_outcome",
        channel: row.channel,
        recordId: row.recordId,
        providerReference: row.providerReferences[0] ?? null,
        state: row.state,
        currencyCode: row.currencyCode,
        expectedGrossMinor: row.grossMinor,
        expectedFeeMinor: row.feeMinor,
        expectedNetMinor: row.netMinor,
        grossDiffMinor: 0n,
        feeDiffMinor: 0n,
        netDiffMinor: 0n,
        autoPostBlocked: true,
        reason:
          lowerState === "unknown"
            ? row.failureReason ?? "Provider returned an ambiguous or unverified outcome."
            : isStale
              ? `Collection prompt remains '${row.state}' past timeout window (${Math.floor(ageMs / 1000)}s).`
              : `Collection prompt is '${row.state}' awaiting verified provider confirmation.`,
        recommendedAction: "Verify provider status before posting; do not initiate a second request.",
      })
    }

    if (row.channel === "bank_statement_import" && row.failureReason) {
      const isDup = row.failureReason.toLowerCase().includes("duplicate")
      items.push({
        id: `import:${row.recordId}:review`,
        category: isDup ? "duplicate_conflict" : "settlement_difference",
        channel: row.channel,
        recordId: row.recordId,
        providerReference: row.providerReferences[0] ?? null,
        state: row.state,
        currencyCode: row.currencyCode,
        expectedGrossMinor: row.grossMinor,
        expectedFeeMinor: row.feeMinor,
        expectedNetMinor: row.netMinor,
        grossDiffMinor: 0n,
        feeDiffMinor: 0n,
        netDiffMinor: 0n,
        autoPostBlocked: true,
        reason: row.failureReason,
        recommendedAction: isDup
          ? "Exclude duplicated statement row; cash is already captured."
          : "Correct statement row before approving import.",
      })
    }
  }

  for (const ev of input.providerEvidence ?? []) {
    const evRefs = [
      canonicalProviderReference(ev.providerReference),
      ...(ev.financialTransactionId ? [canonicalProviderReference(ev.financialTransactionId)] : []),
    ].filter((ref) => ref.length > 0)
    const row = input.records.find((cand) =>
      cand.providerReferences.some((ref) => evRefs.includes(canonicalProviderReference(ref))),
    )
    if (!row) continue
    const res = reconcileProviderSettlementEvidence(
      {
        currencyCode: row.currencyCode,
        grossMinor: row.grossMinor,
        feeMinor: row.feeMinor,
        netMinor: row.netMinor,
      },
      ev,
    )
    if (res.category) {
      items.push({
        id: `${row.channel}:${row.recordId}:evidence`,
        category: res.category,
        channel: row.channel,
        recordId: row.recordId,
        providerReference: ev.providerReference,
        state: row.state,
        currencyCode: row.currencyCode,
        expectedGrossMinor: row.grossMinor,
        expectedFeeMinor: row.feeMinor,
        expectedNetMinor: row.netMinor,
        grossDiffMinor: res.grossDiffMinor,
        feeDiffMinor: res.feeDiffMinor,
        netDiffMinor: res.netDiffMinor,
        autoPostBlocked: res.autoPostBlocked,
        reason: res.reason,
        recommendedAction:
          res.category === "settlement_difference"
            ? "Reconcile fee-bearer policy and gross/fee/net amounts against provider statement."
            : "Verify provider settlement status before posting.",
      })
    }
  }

  for (let i = 0; i < input.records.length; i += 1) {
    const left = input.records[i]
    if (!left.claimsCash) continue
    for (let j = i + 1; j < input.records.length; j += 1) {
      const right = input.records[j]
      if (!right.claimsCash || left.companyId !== right.companyId) continue
      const isMaterializedPair =
        (left.channel === "mobile_money_intent" &&
          right.channel === "manual_payment" &&
          left.linkedTransactionId === right.recordId) ||
        (right.channel === "mobile_money_intent" &&
          left.channel === "manual_payment" &&
          right.linkedTransactionId === left.recordId)
      if (isMaterializedPair) continue
      const conflict = detectCrossChannelDuplicate(
        {
          channel: right.channel,
          companyId: right.companyId,
          currencyCode: right.currencyCode,
          direction: right.direction,
          amountMinor: right.grossMinor,
          occurredAtMs: right.occurredAtMs,
          counterpartyKey: right.counterpartyKey,
          idempotencyKey: right.idempotencyKey,
          providerReferences: right.providerReferences,
        },
        [left],
      )
      if (!conflict) continue
      const key = `${[left.recordId, right.recordId].sort().join("|")}|${conflict.matchedKey}`
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
      items.push({
        id: `dup:${left.channel}:${left.recordId}:${right.channel}:${right.recordId}`,
        category: "duplicate_conflict",
        channel: right.channel,
        recordId: right.recordId,
        providerReference: conflict.matchedKey,
        state: right.state,
        currencyCode: right.currencyCode,
        expectedGrossMinor: right.grossMinor,
        expectedFeeMinor: right.feeMinor,
        expectedNetMinor: right.netMinor,
        grossDiffMinor: 0n,
        feeDiffMinor: 0n,
        netDiffMinor: 0n,
        autoPostBlocked: true,
        reason: conflict.reason,
        recommendedAction: "Void or exclude the duplicate entry so cash is never posted twice.",
      })
    }
  }

  let uncertainOutcomes = 0
  let settlementDifferences = 0
  let duplicateConflicts = 0
  let autoPostBlockedCount = 0
  for (const item of items) {
    if (item.category === "uncertain_outcome") uncertainOutcomes += 1
    else if (item.category === "settlement_difference") settlementDifferences += 1
    else duplicateConflicts += 1
    if (item.autoPostBlocked) autoPostBlockedCount += 1
  }

  return {
    items,
    summary: {
      totalItems: items.length,
      uncertainOutcomes,
      settlementDifferences,
      duplicateConflicts,
      autoPostBlockedCount,
    },
  }
}

export interface LiveActivationEvidenceInput {
  readonly approvalReference: string
  readonly approvedBy: string
  readonly sandboxVerified: boolean
  readonly evidenceReference: string
}

export interface LiveCollectionReadiness {
  readonly allowed: boolean
  readonly reason: string
}

export function evaluateLiveCollectionReadiness(input: {
  readonly environment: string
  readonly liveCollectionFlagEnabled: boolean
  readonly connectionHealthy: boolean
  readonly evidence: LiveActivationEvidenceInput | null
}): LiveCollectionReadiness {
  if (input.environment.trim().toLowerCase() !== "live") {
    return { allowed: true, reason: "Sandbox collection mode." }
  }
  if (!input.liveCollectionFlagEnabled) {
    return {
      allowed: false,
      reason: "Live collections are gated off by default until LUMIERE_MOMO_LIVE_COLLECTION_ENABLED=1 is authorized.",
    }
  }
  if (
    !input.evidence ||
    input.evidence.approvalReference.trim().length < 3 ||
    input.evidence.approvedBy.trim().length < 2 ||
    !input.evidence.sandboxVerified ||
    input.evidence.evidenceReference.trim().length < 3
  ) {
    return {
      allowed: false,
      reason: "Controlled live activation requires signed approval and sandbox verification evidence.",
    }
  }
  if (!input.connectionHealthy) {
    return {
      allowed: false,
      reason: "Live connection must pass a healthy credential check before live collection.",
    }
  }
  return { allowed: true, reason: "Authorized controlled live collection ready." }
}
