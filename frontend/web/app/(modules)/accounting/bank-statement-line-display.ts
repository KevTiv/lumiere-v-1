import { formatInvoiceMoney } from "../../../../packages/ui/src/accounting-components/invoice-document"

export interface BankStatementLineRow {
  paymentRef?: unknown
  payment_ref?: unknown
  narration?: unknown
  name?: unknown
  label?: unknown
  transactionType?: unknown
  transaction_type?: unknown
  accountNumber?: unknown
  account_number?: unknown
  partnerId?: unknown
  partner_id?: unknown
  partnerName?: unknown
  partner_name?: unknown
  currencyId?: unknown
  currency_id?: unknown
  journalCurrencyId?: unknown
  journal_currency_id?: unknown
  foreignCurrencyId?: unknown
  foreign_currency_id?: unknown
  amount?: unknown
}

export interface BankStatementCurrencyRow {
  currencyId?: unknown
  currency_id?: unknown
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function idString(value: unknown): string | undefined {
  if (value == null || value === "") return undefined
  return String(value)
}

/**
 * Resolve a human-readable description for a bank statement line from its
 * reference/narration/label/transaction metadata.
 */
export function bankStatementLineDescription(line: BankStatementLineRow): string {
  const direct =
    trimmedText(line.paymentRef) ||
    trimmedText(line.payment_ref) ||
    trimmedText(line.narration) ||
    trimmedText(line.name) ||
    trimmedText(line.label)
  if (direct) return direct

  const transactionType = trimmedText(line.transactionType) || trimmedText(line.transaction_type)
  const accountNumber = trimmedText(line.accountNumber) || trimmedText(line.account_number)
  if (transactionType && accountNumber) {
    return `${transactionType} · ${accountNumber}`
  }
  return transactionType || accountNumber || "—"
}

/**
 * Resolve a bank statement line's partner to a display name rather than a raw ID.
 */
export function bankStatementLinePartner(
  line: BankStatementLineRow,
  partnerLabelMap: ReadonlyMap<string, string>,
): string {
  const partnerId = idString(line.partnerId ?? line.partner_id)
  if (partnerId) {
    const resolved = partnerLabelMap.get(partnerId)
    if (resolved) return resolved
  }
  const inlineName = trimmedText(line.partnerName) || trimmedText(line.partner_name)
  return inlineName || "—"
}

export interface BankStatementLineCurrencyInfo {
  id?: string
  code?: string
  display: string
}

function isoCodeFromMap(
  id: string | undefined,
  currencyCodeMap: ReadonlyMap<string, string>,
): string | undefined {
  if (!id) return undefined
  const raw = currencyCodeMap.get(id)?.trim().toUpperCase()
  return raw && /^[A-Z]{3}$/.test(raw) ? raw : undefined
}

/**
 * Resolve the primary currency (and optional foreign currency label) for a bank statement line.
 */
export function bankStatementLineCurrency(
  line: BankStatementLineRow,
  statement: BankStatementCurrencyRow | null | undefined,
  currencyCodeMap: ReadonlyMap<string, string>,
): BankStatementLineCurrencyInfo {
  const id =
    idString(line.currencyId ?? line.currency_id) ??
    idString(line.journalCurrencyId ?? line.journal_currency_id) ??
    idString(statement?.currencyId ?? statement?.currency_id)
  const code = isoCodeFromMap(id, currencyCodeMap)
  const foreignId = idString(line.foreignCurrencyId ?? line.foreign_currency_id)
  const foreignCode = foreignId && foreignId !== id ? isoCodeFromMap(foreignId, currencyCodeMap) : undefined

  if (code && foreignCode) {
    return { id, code, display: `${code} (${foreignCode})` }
  }
  if (code) {
    return { id, code, display: code }
  }
  const fallbackName = id ? currencyCodeMap.get(id)?.trim() : undefined
  return { id, code: undefined, display: fallbackName || "—" }
}

/**
 * Format a bank statement line amount using the shared accounting money formatter.
 */
export function bankStatementLineFormattedAmount(
  line: BankStatementLineRow,
  statement: BankStatementCurrencyRow | null | undefined,
  currencyCodeMap: ReadonlyMap<string, string>,
): string {
  const currency = bankStatementLineCurrency(line, statement, currencyCodeMap)
  const raw = line.amount
  const numeric = typeof raw === "number" ? raw : raw == null || raw === "" ? null : Number(raw)
  return formatInvoiceMoney(numeric != null && Number.isFinite(numeric) ? numeric : null, {
    id: currency.id,
    code: currency.code,
  })
}
