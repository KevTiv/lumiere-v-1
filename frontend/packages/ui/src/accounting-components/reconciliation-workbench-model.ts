import { bankSettlementAttempt, type BankSettlementAttempt } from "@lumiere/erp-shared/bank-settlement-lifecycle"
import type { ModuleDataState } from "../lib/module-data-state"
import { formatTimestampLike } from "../lib/entity-row-values"

type ScopeId = string | number | bigint
interface ScopedRow { id?: unknown; organizationId?: unknown; companyId?: unknown }
export interface ReconciliationStatementSource extends ScopedRow {
  name?: unknown; reference?: unknown; state?: unknown; journalId?: unknown; currencyId?: unknown
}
export interface ReconciliationBankLineSource {
  id?: unknown; organizationId?: unknown; statementId?: unknown; journalId?: unknown
  date?: unknown; amount?: unknown; amountCurrency?: unknown; currencyId?: unknown
  journalCurrencyId?: unknown; foreignCurrencyId?: unknown; isReconciled?: unknown
  partnerId?: unknown; accountNumber?: unknown; transactionType?: unknown; moveIds?: readonly unknown[]
  paymentIds?: readonly unknown[]; metadata?: unknown; amountResidual?: unknown
}
export interface ReconciliationMoveLineSource extends ScopedRow {
  moveId?: unknown; accountId?: unknown; name?: unknown; ref?: unknown; ref_?: unknown
  parentState?: unknown; companyCurrencyId?: unknown; currencyId?: unknown
  balance?: unknown; debit?: unknown; credit?: unknown; amountResidual?: unknown; blocked?: unknown; partnerId?: unknown
  isMatching?: unknown; amountCurrency?: unknown
}
export interface ReconciliationMoveSource extends ScopedRow {
  name?: unknown; ref?: unknown; state?: unknown; moveType?: unknown; partnerId?: unknown; invoicePartnerDisplayName?: unknown
}
export interface ReconciliationAccountSource extends ScopedRow { name?: unknown; code?: unknown; reconcile?: unknown; deprecated?: unknown; internalType?: unknown }
export interface ReconciliationCurrencySource { id?: unknown; name?: unknown; code?: unknown; decimalPlaces?: unknown; roundingFactor?: unknown }
export interface ReconciliationSuggestionSource { entityId?: unknown; statementLineId?: unknown; organizationId?: unknown }
export interface ReconciliationPartnerSource extends ScopedRow { name?: unknown }
export interface ReconciliationSource {
  organizationId: ScopeId
  companyId: ScopeId
  companyCurrencyId: unknown
  state: ModuleDataState
  statement: ReconciliationStatementSource | null
  line: ReconciliationBankLineSource | null
  bankLines: readonly ReconciliationBankLineSource[]
  moveLines: readonly ReconciliationMoveLineSource[]
  moves: readonly ReconciliationMoveSource[]
  accounts: readonly ReconciliationAccountSource[]
  currencies: readonly ReconciliationCurrencySource[]
  suggestions?: readonly ReconciliationSuggestionSource[]
  partners?: readonly ReconciliationPartnerSource[]
}
export interface ReconciliationDocumentItem {
  id: string; moveId: string; documentLabel: string; href: string
}
export interface ReconciliationCandidate extends ReconciliationDocumentItem {
  partnerId: string; accountId: string; description: string; partner: string
  accountLabel: string; amount: number; suggested: boolean
}
export interface ReconciliationContext {
  key: string; organizationId: string; companyId: string; statementId: string; lineId: string
  statementLabel: string; lineLabel: string; amount: number; currencyId: string; currencyCode?: string; decimalPlaces: number
  dateLabel?: string; partnerLabel?: string
}
export interface ReconciliationAllocationItem {
  id: string
  documentLabel: string
  amount: number
}
export type ReconciliationProjection =
  | { status: "unavailable"; state: ModuleDataState }
  | { status: "blocked"; message: string; currencyException?: { context: ReconciliationContext; foreignCurrencies: string[]; items: ReconciliationDocumentItem[] } }
  | { status: "ready"; context: ReconciliationContext; candidates: ReconciliationCandidate[]; foreignItems: ReconciliationDocumentItem[] }
export interface ReconciliationRequest {
  readonly organizationId: string; readonly companyId: string; readonly statementId: string; readonly lineId: string
  readonly moveLineIds: readonly string[]; readonly amountResidual: 0
}

/** Exact tenant-local IDs never pass through lossy Number coercion. */
export function reconciliationId(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null
  const id = String(value)
  return /^[1-9]\d*$/.test(id) && BigInt(id) <= 18446744073709551615n ? id : null
}
function amount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string" || value.trim() === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
function text(value: unknown): string { return typeof value === "string" ? value : "" }
function minorUnits(value: number, decimalPlaces: number): number | null {
  const scaled = value * 10 ** decimalPlaces
  const integer = Math.round(scaled)
  return Number.isSafeInteger(integer) && Math.abs(integer - scaled) <= 0.000001 ? integer : null
}
function tag(value: unknown): string {
  if (typeof value === "string") return value
  return value != null && typeof value === "object" && "tag" in value ? text(value.tag) : ""
}
function inScope(row: ScopedRow, organizationId: string, companyId: string): boolean {
  return reconciliationId(row.organizationId) === organizationId && reconciliationId(row.companyId) === companyId
}
function uniqueRows<Row extends { id?: unknown }>(rows: readonly Row[]): Map<string, Row> {
  const result = new Map<string, Row>()
  const duplicate = new Set<string>()
  for (const row of rows) {
    const id = reconciliationId(row.id)
    if (!id || duplicate.has(id)) continue
    if (result.has(id)) { result.delete(id); duplicate.add(id) } else result.set(id, row)
  }
  return result
}
function currencyCode(currency: ReconciliationCurrencySource | undefined): string | undefined {
  const code = text(currency?.code).trim().toUpperCase()
  return /^[A-Z]{3}$/.test(code) ? code : undefined
}
function documentItem(id: string, moveId: string, move: ReconciliationMoveSource): ReconciliationDocumentItem {
  return { id, moveId, documentLabel: text(move.name).trim() || `Journal entry #${moveId}`, href: `/accounting/invoices/${encodeURIComponent(moveId)}` }
}

/** Recovery context is independent of new-match eligibility and includes posted statements. */
export function reconciliationLifecycleContext(source: ReconciliationSource): ReconciliationContext | null {
  if (source.state.status !== "ready") return null
  const organizationId = reconciliationId(source.organizationId), companyId = reconciliationId(source.companyId), currencyId = reconciliationId(source.companyCurrencyId)
  const statement = source.statement, focusedId = reconciliationId(source.line?.id)
  const line = focusedId ? uniqueRows(source.bankLines).get(focusedId) : undefined
  if (!organizationId || !companyId || !currencyId || !statement || !line || !inScope(statement, organizationId, companyId)
    || !["Open", "Posted"].includes(tag(statement.state))) return null
  const statementId = reconciliationId(statement.id), lineId = reconciliationId(line.id), journalId = reconciliationId(statement.journalId)
  const bankAmount = amount(line.amount), currency = uniqueRows(source.currencies).get(currencyId), decimalPlaces = amount(currency?.decimalPlaces)
  if (!statementId || !lineId || !journalId || reconciliationId(line.organizationId) !== organizationId || reconciliationId(line.statementId) !== statementId
    || reconciliationId(line.journalId) !== journalId || bankAmount == null || bankAmount === 0 || decimalPlaces == null
    || !Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6 || amount(currency?.roundingFactor) !== 10 ** -decimalPlaces
    || minorUnits(bankAmount, decimalPlaces) == null || reconciliationId(statement.currencyId) !== currencyId
    || reconciliationId(line.journalCurrencyId) !== currencyId || !(line.currencyId === null || reconciliationId(line.currencyId) === currencyId)
    || line.foreignCurrencyId !== null) return null
  const code = text(currency?.code).trim().toUpperCase()
  return { key: [organizationId, companyId, statementId, lineId].join(":"), organizationId, companyId, statementId, lineId,
    statementLabel: text(statement.name) || text(statement.reference) || `Statement #${statementId}`, lineLabel: text(line.transactionType) || `Bank line #${lineId}`,
    amount: bankAmount, currencyId, decimalPlaces, ...(/^[A-Z]{3}$/.test(code) ? { currencyCode: code } : {}) }
}

/** Display booked amounts only after lifecycle readback verifies the settlement. */
export function reconciliationBookedAllocations(
  source: ReconciliationSource,
  verified: BankSettlementAttempt | undefined,
  request: ReconciliationRequest,
): { context: ReconciliationContext; items: ReconciliationAllocationItem[]; residual: number } | null {
  if (verified?.status !== "settled" || verified.allocationApplied !== true || !verified.selectedResiduals) return null
  const context = reconciliationLifecycleContext(source)
  if (!context || context.lineId !== request.lineId || context.statementId !== request.statementId
    || context.organizationId !== request.organizationId || context.companyId !== request.companyId) return null
  const line = uniqueRows(source.bankLines).get(context.lineId)
  const current = bankSettlementAttempt(line?.metadata)
  const residual = amount(line?.amountResidual)
  if (!line || current?.attemptId !== verified.attemptId || current.generation !== verified.generation
    || current.paymentId !== verified.paymentId || current.status !== "settled" || current.allocationApplied !== true
    || line.isReconciled !== true || residual !== 0 || !Array.isArray(line.paymentIds)
    || line.paymentIds.length !== 1 || reconciliationId(line.paymentIds[0]) !== verified.paymentId
    || !Array.isArray(line.moveIds) || line.moveIds.length !== request.moveLineIds.length
    || verified.selectedResiduals.length !== request.moveLineIds.length) return null

  const linked = new Set(line.moveIds.map(reconciliationId))
  const requested = new Set(request.moveLineIds)
  if (linked.size !== requested.size || linked.has(null) || !request.moveLineIds.every((id) => linked.has(id))) return null
  const moveLines = uniqueRows(source.moveLines)
  const moves = uniqueRows(source.moves)
  const items: ReconciliationAllocationItem[] = []
  let totalMinor = 0n
  for (const snapshot of verified.selectedResiduals) {
    if (!requested.delete(snapshot.lineId)) return null
    const journalItem = moveLines.get(snapshot.lineId)
    const move = snapshot.moveId ? moves.get(snapshot.moveId) : undefined
    const allocated = minorUnits(snapshot.residual, context.decimalPlaces)
    if (!journalItem || !move || !snapshot.moveId || reconciliationId(journalItem.moveId) !== snapshot.moveId
      || !inScope(journalItem, context.organizationId, context.companyId)
      || !inScope(move, context.organizationId, context.companyId)
      || tag(journalItem.parentState) !== "Posted" || tag(move.state) !== "Posted"
      || reconciliationId(journalItem.currencyId) !== context.currencyId || amount(journalItem.amountResidual) !== 0
      || allocated === null || Math.sign(allocated) !== Math.sign(context.amount)) return null
    totalMinor += BigInt(allocated)
    const { documentLabel } = documentItem(snapshot.lineId, snapshot.moveId, move)
    items.push({ id: snapshot.lineId, documentLabel, amount: snapshot.residual })
  }
  if (totalMinor !== BigInt(minorUnits(context.amount, context.decimalPlaces)!) || requested.size) return null
  return { context, items, residual }
}

/**
 * Exact invoice/bill settlement review. Canonical signed residuals are used only
 * when every amount is in base currency; payment posting uses its approval gate.
 */
export function projectReconciliation(source: ReconciliationSource): ReconciliationProjection {
  if (source.state.status !== "ready") return { status: "unavailable", state: source.state }
  const organizationId = reconciliationId(source.organizationId)
  const companyId = reconciliationId(source.companyId)
  const currencyId = reconciliationId(source.companyCurrencyId)
  const statement = source.statement
  if (!source.line || !statement) return { status: "blocked", message: "Choose a statement line to review its possible matches." }
  const focusedId = reconciliationId(source.line.id)
  const line = focusedId ? uniqueRows(source.bankLines).get(focusedId) : undefined
  if (!line) return { status: "blocked", message: "The current bank line is unavailable or ambiguous. Refresh before matching." }
  if (!organizationId || !companyId || !currencyId || !inScope(statement, organizationId, companyId)) return { status: "blocked", message: "The statement’s company or base currency is unavailable. Refresh before matching." }
  const statementId = reconciliationId(statement.id)
  const lineId = reconciliationId(line.id)
  const journalId = reconciliationId(statement.journalId)
  if (!statementId || !lineId || !journalId || reconciliationId(line.organizationId) !== organizationId || reconciliationId(line.statementId) !== statementId || reconciliationId(line.journalId) !== journalId) return { status: "blocked", message: "The bank line does not belong to this statement and company." }
  if (tag(statement.state) !== "Open") return { status: "blocked", message: "Open the statement before matching its lines." }
  if (line.isReconciled !== false) return { status: "blocked", message: line.isReconciled === true ? "This bank line is already matched." : "The bank line’s matching status is unavailable." }
  const bankAmount = amount(line.amount)
  if (bankAmount === null || bankAmount === 0) return { status: "blocked", message: "A known, non-zero bank amount is required. Missing amounts are not treated as zero." }
  const currencies = uniqueRows(source.currencies)
  const currency = currencies.get(currencyId)
  const bankCurrencyId = reconciliationId(line.journalCurrencyId)
  const foreignIds = [...new Set([statement.currencyId, line.journalCurrencyId, line.currencyId, line.foreignCurrencyId]
    .map(reconciliationId).filter((id): id is string => id !== null && id !== currencyId))]
  const date = formatTimestampLike(line.date)
  const bankContext = {
    key: [organizationId, companyId, statementId, lineId].join(":"), organizationId, companyId, statementId, lineId,
    statementLabel: text(statement.name) || text(statement.reference) || `Statement #${statementId}`,
    lineLabel: text(line.transactionType) || text(line.accountNumber) || `Bank line #${lineId}`, amount: bankAmount,
    ...(date ? { dateLabel: date.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" }) } : {}),
  }
  if (foreignIds.length && bankCurrencyId && reconciliationId(statement.currencyId) && Array.isArray(line.moveIds)
    && line.moveIds.length === 0 && !line.paymentIds?.length) {
    const bankCurrency = currencies.get(bankCurrencyId)
    const precision = amount(bankCurrency?.decimalPlaces)
    const decimalPlaces = precision !== null && Number.isInteger(precision) && precision >= 0 && precision <= 6 ? precision : 6
    // Current references let a selected document survive an FX classification change.
    // They are read-only and never enter the settlement candidate set.
    const moves = uniqueRows(source.moves)
    const items: ReconciliationDocumentItem[] = []
    for (const [id, row] of uniqueRows(source.moveLines)) {
      const moveId = reconciliationId(row.moveId)
      const move = moveId ? moves.get(moveId) : undefined
      if (moveId && move && inScope(row, organizationId, companyId) && inScope(move, organizationId, companyId)
        && tag(move.state) === "Posted" && tag(move.moveType) === (bankAmount > 0 ? "OutInvoice" : "InInvoice")) {
        items.push(documentItem(id, moveId, move))
      }
    }
    return { status: "blocked", message: "This desk supports base-currency matches only. Foreign-currency lines require expert review.", currencyException: {
      context: { ...bankContext, currencyId: bankCurrencyId, currencyCode: currencyCode(bankCurrency), decimalPlaces },
      foreignCurrencies: foreignIds.map((id) => currencyCode(currencies.get(id)) ?? `#${id}`), items,
    } }
  }
  const decimalPlaces = amount(currency?.decimalPlaces)
  if (decimalPlaces === null || !Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6 || amount(currency?.roundingFactor) !== 10 ** -decimalPlaces) return { status: "blocked", message: "Supported currency precision is unavailable. Expert review is required before matching." }
  const bankMinor = minorUnits(bankAmount, decimalPlaces)
  if (bankMinor === null) return { status: "blocked", message: "The bank amount cannot be represented exactly at this currency’s precision." }
  if (reconciliationId(statement.currencyId) !== currencyId || reconciliationId(line.journalCurrencyId) !== currencyId || !(line.currencyId === null || reconciliationId(line.currencyId) === currencyId) || line.foreignCurrencyId !== null) return { status: "blocked", message: "This desk supports base-currency matches only. Foreign-currency lines require expert review." }
  if (!Array.isArray(line.moveIds) || line.moveIds.length > 0) return { status: "blocked", message: "Existing or unavailable bank links require expert review before making another match." }
  const linkedIds = new Set<string>()
  for (const bankLine of source.bankLines) {
    if (!reconciliationId(bankLine.organizationId)) return { status: "blocked", message: "Existing bank links have incomplete organization scope. Refresh before selecting records." }
    if (reconciliationId(bankLine.organizationId) !== organizationId) continue
    if (!Array.isArray(bankLine.moveIds)) return { status: "blocked", message: "Existing bank links are unavailable. Refresh before selecting records." }
    for (const id of bankLine.moveIds) {
      const exact = reconciliationId(id)
      if (!exact) return { status: "blocked", message: "An existing bank link is incomplete. Refresh before selecting records." }
      linkedIds.add(exact)
    }
  }
  const moves = uniqueRows(source.moves)
  const accounts = uniqueRows(source.accounts)
  const suggestions = new Set((source.suggestions ?? []).filter((row) => reconciliationId(row.organizationId) === organizationId && reconciliationId(row.statementLineId) === lineId).map((row) => reconciliationId(row.entityId)))
  const candidates: ReconciliationCandidate[] = []
  const foreignItems: ReconciliationDocumentItem[] = []
  for (const [id, row] of uniqueRows(source.moveLines)) {
    if (!inScope(row, organizationId, companyId) || linkedIds.has(id) || row.blocked !== false || row.isMatching === true || tag(row.parentState) !== "Posted") continue
    const itemCurrency = reconciliationId(row.currencyId)
    if (reconciliationId(row.companyCurrencyId) !== currencyId || !itemCurrency) continue
    const moveId = reconciliationId(row.moveId)
    const accountId = reconciliationId(row.accountId)
    const move = moveId ? moves.get(moveId) : undefined
    const account = accountId ? accounts.get(accountId) : undefined
    const partnerId = reconciliationId(move?.partnerId)
    if (!moveId || !accountId || !move || !inScope(move, organizationId, companyId) || tag(move.state) !== "Posted" || !account || !inScope(account, organizationId, companyId) || account.reconcile !== true || account.deprecated !== false
      || tag(move.moveType) !== (bankAmount > 0 ? "OutInvoice" : "InInvoice")
      || tag(account.internalType).toLowerCase() !== (bankAmount > 0 ? "receivable" : "payable")
      || !partnerId || reconciliationId(row.partnerId) !== partnerId
      || (line.partnerId != null && reconciliationId(line.partnerId) !== partnerId)) continue
    const balance = amount(row.balance), debit = amount(row.debit), credit = amount(row.credit), residual = amount(row.amountResidual)
    if (balance === null || debit === null || credit === null || residual === null || debit < 0 || credit < 0 || residual === 0 || Math.sign(residual) !== Math.sign(bankAmount) || Math.sign(residual) !== Math.sign(balance)) continue
    const balanceMinor = minorUnits(balance, decimalPlaces), debitMinor = minorUnits(debit, decimalPlaces), creditMinor = minorUnits(credit, decimalPlaces), residualMinor = minorUnits(residual, decimalPlaces)
    if (balanceMinor === null || debitMinor === null || creditMinor === null || residualMinor === null || debitMinor - creditMinor !== balanceMinor || Math.abs(residualMinor) > Math.abs(balanceMinor)) continue
    const document = documentItem(id, moveId, move)
    if (itemCurrency !== currencyId) {
      foreignItems.push(document)
      continue
    }
    if (row.amountCurrency != null) {
      const amountCurrency = amount(row.amountCurrency)
      if (amountCurrency == null || minorUnits(amountCurrency, decimalPlaces) !== balanceMinor) continue
    }
    candidates.push({ ...document, partnerId, accountId, description: text(row.name) || text(row.ref) || text(row.ref_) || text(move.ref) || "Journal item", partner: text(move.invoicePartnerDisplayName), accountLabel: [text(account.code), text(account.name)].filter(Boolean).join(" · ") || `Account #${accountId}`, amount: residual, suggested: suggestions.has(id) })
  }
  candidates.sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.documentLabel.localeCompare(b.documentLabel) || a.id.localeCompare(b.id))
  foreignItems.sort((a, b) => a.documentLabel.localeCompare(b.documentLabel) || a.id.localeCompare(b.id))
  const partnerId = reconciliationId(line.partnerId)
  const partner = partnerId ? uniqueRows(source.partners ?? []).get(partnerId) : undefined
  const partnerLabel = partner && reconciliationId(partner.organizationId) === organizationId && (partner.companyId === null || reconciliationId(partner.companyId) === companyId) ? text(partner.name) : ""
  return { status: "ready", context: { ...bankContext, currencyId, decimalPlaces, currencyCode: currencyCode(currency), ...(partnerLabel ? { partnerLabel } : {}) }, candidates, foreignItems }
}

export type ReconciliationIssue = "stale_selection" | "mixed_partners" | "mixed_accounts" | "incomplete_document" | "foreign_document" | "unavailable_amount" | "short_payment" | "excess_payment"

export function reconciliationSelection(projection: ReconciliationProjection, selectedIds: readonly string[]) {
  if (projection.status !== "ready") return { selected: [] as ReconciliationCandidate[], total: null, difference: null, request: null, issue: null }
  const selected = projection.candidates.filter((row) => selectedIds.includes(row.id))
  const documents = new Set(selected.map((row) => row.moveId))
  const scale = 10 ** projection.context.decimalPlaces
  const totalMinor = selected.reduce((sum, row) => sum + minorUnits(row.amount, projection.context.decimalPlaces)!, 0)
  const bankMinor = minorUnits(projection.context.amount, projection.context.decimalPlaces)!
  const differenceMinor = bankMinor - totalMinor
  const total = Number.isSafeInteger(totalMinor) ? totalMinor / scale : null
  const difference = Number.isSafeInteger(differenceMinor) ? differenceMinor / scale : null
  let issue: ReconciliationIssue | null = null
  if (selectedIds.length > 0) {
    if (projection.foreignItems.some((row) => documents.has(row.moveId) || selectedIds.includes(row.id))) issue = "foreign_document"
    else if (selected.length !== selectedIds.length || new Set(selectedIds).size !== selectedIds.length) issue = "stale_selection"
    else if (new Set(selected.map((row) => row.partnerId)).size !== 1) issue = "mixed_partners"
    else if (new Set(selected.map((row) => row.accountId)).size !== 1) issue = "mixed_accounts"
    else if (projection.candidates.some((row) => documents.has(row.moveId) && !selectedIds.includes(row.id))) issue = "incomplete_document"
    else if (total === null || difference === null) issue = "unavailable_amount"
    else if (differenceMinor !== 0) issue = Math.abs(totalMinor) > Math.abs(bankMinor) ? "short_payment" : "excess_payment"
  }
  const { organizationId, companyId, statementId, lineId } = projection.context
  const request: ReconciliationRequest | null = selected.length > 0 && issue === null && differenceMinor === 0
    ? { organizationId, companyId, statementId, lineId, moveLineIds: selected.map((row) => row.id), amountResidual: 0 }
    : null
  return { selected, total, difference, request, issue }
}

export type ReconciliationSettlementMode = "exact_match" | "partial_settlement" | "overpayment_with_unapplied"

export interface ReconciliationLineAllocationInput {
  readonly lineId: string
  readonly appliedAmount: number
}

export interface ReconciliationExplicitLineAllocation {
  readonly moveLineId: string
  readonly invoiceId: string
  readonly documentLabel: string
  readonly residualBefore: number
  readonly appliedAmount: number
  readonly residualAfter: number
}

export interface ReconciliationExplicitRequest {
  readonly organizationId: string
  readonly companyId: string
  readonly statementId: string
  readonly lineId: string
  readonly moveLineIds: readonly string[]
  readonly amountResidual: number
}

export interface ReconciliationExplicitPlan {
  readonly mode: ReconciliationSettlementMode
  readonly bankAmount: number
  readonly totalApplied: number
  readonly unappliedAmount: number
  readonly lines: readonly ReconciliationExplicitLineAllocation[]
  readonly metadataPayload: {
    readonly bankSettlementPlan: {
      readonly allocations: readonly { readonly moveLineId: number; readonly invoiceId: number; readonly appliedAmount: number }[]
      readonly unappliedAmount: number
    }
  }
  readonly request: ReconciliationExplicitRequest
}

export type ReconciliationExplicitPlanResult =
  | { readonly ok: true; readonly plan: ReconciliationExplicitPlan }
  | { readonly ok: false; readonly issue: ReconciliationIssue | "invalid_amount" | "unapplied_with_open_invoice"; readonly message: string }

/**
 * Evaluate explicit per-invoice/per-line settlement amounts for partial settlements
 * (e.g., 60 against 100 leaving 40 open) and overpayments (e.g., 110 against 100
 * leaving 10 identifiable and unapplied), preserving exact currency precision.
 */
export function evaluateExplicitReconciliationPlan(
  projection: ReconciliationProjection,
  allocations: readonly ReconciliationLineAllocationInput[],
  unappliedAmount = 0,
): ReconciliationExplicitPlanResult {
  if (projection.status !== "ready") {
    return { ok: false, issue: "stale_selection", message: "Refresh the current bank line and open items before reviewing amounts." }
  }
  if (allocations.length === 0) {
    return { ok: false, issue: "invalid_amount", message: "Select at least one open invoice or bill line to allocate." }
  }
  const decimals = projection.context.decimalPlaces
  const scale = 10 ** decimals
  const bankMinor = minorUnits(projection.context.amount, decimals)
  const unappliedMinor = minorUnits(unappliedAmount, decimals)
  if (bankMinor === null || bankMinor === 0 || unappliedMinor === null || unappliedMinor < 0) {
    return { ok: false, issue: "unavailable_amount", message: "Bank or unapplied amount is invalid at this currency’s precision." }
  }

  const bankSign = Math.sign(bankMinor)
  const bankAbs = Math.abs(bankMinor)
  const candidateById = new Map(projection.candidates.map((row) => [row.id, row]))
  const seen = new Set<string>()
  const partners = new Set<string>()
  const accounts = new Set<string>()
  const documents = new Set<string>()
  const plannedLines: ReconciliationExplicitLineAllocation[] = []
  let totalAppliedMinor = 0
  let anyPartial = false

  for (const entry of allocations) {
    if (seen.has(entry.lineId)) {
      return { ok: false, issue: "stale_selection", message: "Duplicate invoice lines cannot be allocated twice." }
    }
    seen.add(entry.lineId)
    const candidate = candidateById.get(entry.lineId)
    if (!candidate) {
      return { ok: false, issue: "stale_selection", message: "A selected item is no longer eligible." }
    }
    documents.add(candidate.moveId)
    partners.add(candidate.partnerId)
    accounts.add(candidate.accountId)

    const openMinor = minorUnits(candidate.amount, decimals)
    const appliedMinor = minorUnits(entry.appliedAmount, decimals)
    if (openMinor === null || appliedMinor === null || appliedMinor <= 0) {
      return { ok: false, issue: "invalid_amount", message: "Each per-invoice allocation must be positive at currency precision." }
    }
    const openAbs = Math.abs(openMinor)
    if (appliedMinor > openAbs) {
      return { ok: false, issue: "invalid_amount", message: `${candidate.documentLabel}: applied amount exceeds the current open residual.` }
    }
    const residualAfterAbs = openAbs - appliedMinor
    if (residualAfterAbs > 0) anyPartial = true
    totalAppliedMinor += appliedMinor
    plannedLines.push({
      moveLineId: candidate.id,
      invoiceId: candidate.moveId,
      documentLabel: candidate.documentLabel,
      residualBefore: candidate.amount,
      appliedAmount: appliedMinor / scale,
      residualAfter: (residualAfterAbs * bankSign) / scale,
    })
  }

  if (projection.foreignItems.some((row) => documents.has(row.moveId) || seen.has(row.id))) {
    return { ok: false, issue: "foreign_document", message: "Foreign-currency documents require FX review." }
  }
  if (partners.size !== 1) {
    return { ok: false, issue: "mixed_partners", message: "Select documents for a single partner." }
  }
  if (accounts.size !== 1) {
    return { ok: false, issue: "mixed_accounts", message: "Select documents on a single receivable or payable account." }
  }
  if (unappliedMinor > 0 && anyPartial) {
    return { ok: false, issue: "unapplied_with_open_invoice", message: "Apply full open invoice balances before leaving an unapplied overpayment residual." }
  }
  if (totalAppliedMinor + unappliedMinor !== bankAbs) {
    const issue: ReconciliationIssue = totalAppliedMinor + unappliedMinor > bankAbs ? "short_payment" : "excess_payment"
    return { ok: false, issue, message: "Applied invoice amounts plus unapplied residual must exactly equal the bank amount." }
  }

  const mode: ReconciliationSettlementMode =
    unappliedMinor > 0 ? "overpayment_with_unapplied" : anyPartial ? "partial_settlement" : "exact_match"
  const signedUnapplied = (unappliedMinor * bankSign) / scale
  const { organizationId, companyId, statementId, lineId } = projection.context
  return {
    ok: true,
    plan: {
      mode,
      bankAmount: projection.context.amount,
      totalApplied: totalAppliedMinor / scale,
      unappliedAmount: unappliedMinor / scale,
      lines: plannedLines,
      metadataPayload: {
        bankSettlementPlan: {
          allocations: plannedLines.map((row) => ({
            moveLineId: Number(row.moveLineId),
            invoiceId: Number(row.invoiceId),
            appliedAmount: row.appliedAmount,
          })),
          unappliedAmount: unappliedMinor / scale,
        },
      },
      request: {
        organizationId,
        companyId,
        statementId,
        lineId,
        moveLineIds: plannedLines.map((row) => row.moveLineId),
        amountResidual: signedUnapplied,
      },
    },
  }
}

export type BankExceptionCategory = "short" | "excess" | "unmatched" | "conflicting"

export interface BankExceptionQueueItem {
  readonly lineId: string
  readonly statementId: string
  readonly lineLabel: string
  readonly category: BankExceptionCategory
  readonly bankAmount: number
  readonly candidateOpenTotal: number
  readonly difference: number
  readonly unappliedAmount: number
  readonly reason: string
  readonly currencyId: string
  readonly currencyCode?: string
  readonly decimalPlaces: number
}

/**
 * Project a statement-level exception queue classifying open and overpaid bank
 * statement lines into `short`, `excess`, `unmatched`, and `conflicting`.
 */
export function projectBankExceptionQueue(source: ReconciliationSource): readonly BankExceptionQueueItem[] {
  if (source.state.status !== "ready" || !source.statement) return []
  const statementId = reconciliationId(source.statement.id)
  const currencyId = reconciliationId(source.companyCurrencyId)
  if (!statementId || !currencyId) return []
  const currency = uniqueRows(source.currencies).get(currencyId)
  const decimalPlacesRaw = amount(currency?.decimalPlaces)
  const decimalPlaces = decimalPlacesRaw !== null && Number.isInteger(decimalPlacesRaw) && decimalPlacesRaw >= 0 && decimalPlacesRaw <= 6 ? decimalPlacesRaw : 2
  const code = currencyCode(currency)
  const scale = 10 ** decimalPlaces

  const items: BankExceptionQueueItem[] = []
  for (const line of uniqueRows(source.bankLines).values()) {
    if (reconciliationId(line.statementId) !== statementId) continue
    const lineId = reconciliationId(line.id)
    if (!lineId) continue
    const bankAmount = amount(line.amount) ?? 0
    const lineLabel = text(line.transactionType) || text(line.accountNumber) || `Bank line #${lineId}`

    if (line.isReconciled === true) {
      const residual = amount(line.amountResidual) ?? 0
      const residualMinor = minorUnits(residual, decimalPlaces) ?? 0
      if (residualMinor !== 0) {
        const unappliedAmount = Math.abs(residualMinor) / scale
        items.push({
          lineId,
          statementId,
          lineLabel,
          category: "excess",
          bankAmount,
          candidateOpenTotal: Math.abs(bankAmount) - unappliedAmount,
          difference: residual,
          unappliedAmount,
          reason: "Settled receipt retains identifiable unapplied overpayment credit.",
          currencyId,
          ...(code ? { currencyCode: code } : {}),
          decimalPlaces,
        })
      }
      continue
    }

    const projection = projectReconciliation({ ...source, line })
    if (projection.status === "unavailable") continue
    if (projection.status === "blocked") {
      items.push({
        lineId,
        statementId,
        lineLabel,
        category: "conflicting",
        bankAmount,
        candidateOpenTotal: 0,
        difference: bankAmount,
        unappliedAmount: 0,
        reason: projection.message,
        currencyId,
        ...(code ? { currencyCode: code } : {}),
        decimalPlaces,
      })
      continue
    }

    const bankMinor = minorUnits(projection.context.amount, projection.context.decimalPlaces) ?? 0
    const suggested = projection.candidates.filter((c) => c.suggested)
    const pool = suggested.length > 0 ? suggested : projection.candidates
    if (pool.length === 0) {
      items.push({
        lineId,
        statementId,
        lineLabel,
        category: "unmatched",
        bankAmount: projection.context.amount,
        candidateOpenTotal: 0,
        difference: projection.context.amount,
        unappliedAmount: 0,
        reason: projection.foreignItems.length > 0
          ? "Only foreign-currency open items exist for this bank line."
          : "No eligible open invoices or bills match this bank line.",
        currencyId: projection.context.currencyId,
        ...(projection.context.currencyCode ? { currencyCode: projection.context.currencyCode } : {}),
        decimalPlaces: projection.context.decimalPlaces,
      })
      continue
    }

    // Check if an exact single-item match exists; if so, not an exception.
    if (pool.some((row) => minorUnits(row.amount, projection.context.decimalPlaces) === bankMinor)) {
      continue
    }

    const uniquePartners = new Set(pool.map((row) => row.partnerId))
    const uniqueAccounts = new Set(pool.map((row) => row.accountId))
    if (uniquePartners.size > 1 || uniqueAccounts.size > 1) {
      const totalMinor = pool.reduce((sum, row) => sum + (minorUnits(row.amount, projection.context.decimalPlaces) ?? 0), 0)
      items.push({
        lineId,
        statementId,
        lineLabel,
        category: "conflicting",
        bankAmount: projection.context.amount,
        candidateOpenTotal: totalMinor / scale,
        difference: (bankMinor - totalMinor) / scale,
        unappliedAmount: 0,
        reason: uniquePartners.size > 1
          ? "Open candidates span multiple partners; review and assign manually."
          : "Open candidates span multiple receivable/payable accounts.",
        currencyId: projection.context.currencyId,
        ...(projection.context.currencyCode ? { currencyCode: projection.context.currencyCode } : {}),
        decimalPlaces: projection.context.decimalPlaces,
      })
      continue
    }

    const totalMinor = pool.reduce((sum, row) => sum + (minorUnits(row.amount, projection.context.decimalPlaces) ?? 0), 0)
    if (totalMinor === bankMinor) continue
    const isShort = Math.abs(totalMinor) > Math.abs(bankMinor)
    const diffMinor = bankMinor - totalMinor
    items.push({
      lineId,
      statementId,
      lineLabel,
      category: isShort ? "short" : "excess",
      bankAmount: projection.context.amount,
      candidateOpenTotal: totalMinor / scale,
      difference: diffMinor / scale,
      unappliedAmount: isShort ? 0 : Math.abs(diffMinor) / scale,
      reason: isShort
        ? "Bank amount is below open invoice balance (partial settlement review)."
        : "Bank amount exceeds open invoice balance (unapplied overpayment review).",
      currencyId: projection.context.currencyId,
      ...(projection.context.currencyCode ? { currencyCode: projection.context.currencyCode } : {}),
      decimalPlaces: projection.context.decimalPlaces,
    })
  }
  return items
}
