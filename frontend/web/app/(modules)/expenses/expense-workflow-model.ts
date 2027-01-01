import { expenseSheetState } from "@lumiere/erp-shared/state-registry"
import { formatCurrencyAmount, resolveCurrencyCode } from "@lumiere/ui/lib/entity-row-utils"
import { formatTimestampLike } from "@lumiere/ui/lib/entity-row-values"
import { expenseVariantTag } from "../../../lib/expense-state"

export type ExpenseInboxQueue = "to-approve" | "missing-receipt" | "unmatched-card"

export interface ExpenseWorkflowRow {
  id?: unknown
  name?: unknown
  code?: unknown
  externalRef?: unknown
  external_ref?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
  employeeId?: unknown
  employee_id?: unknown
  currencyId?: unknown
  currency_id?: unknown
  companyCurrencyId?: unknown
  company_currency_id?: unknown
  totalAmount?: unknown
  total_amount?: unknown
  amount?: unknown
  date?: unknown
  accountingDate?: unknown
  accounting_date?: unknown
  createdAt?: unknown
  created_at?: unknown
  transactionDate?: unknown
  transaction_date?: unknown
  createDate?: unknown
  create_date?: unknown
  sheetId?: unknown
  sheet_id?: unknown
  state?: unknown
  status?: unknown
  paymentMode?: unknown
  merchantKey?: unknown
  merchant_key?: unknown
  residual?: unknown
}

/** Never turn a missing/foreign company relation into a selectable record. */
export function companyWorkflowRows<T extends ExpenseWorkflowRow>(rows: readonly T[], orgId: bigint, companyId: bigint): T[] {
  if (orgId <= 0n || companyId <= 0n) return []
  return rows.filter(row => String(row.organizationId ?? row.organization_id) === String(orgId)
    && String(row.companyId ?? row.company_id) === String(companyId))
}

export function workflowOptions(rows: readonly ExpenseWorkflowRow[]) {
  return rows.filter(row => row.id != null).map(row => ({
    value: String(row.id),
    label: [row.code, row.name ?? row.externalRef].filter(Boolean).map(String).join(" · ") || `#${String(row.id)}`,
  }))
}

/** An expense can only join a draft report for the same employee and currency. */
export function eligibleExpenseReports(rows: readonly ExpenseWorkflowRow[], expense: ExpenseWorkflowRow) {
  return rows.filter(row => expenseSheetState.id(row.state) === "Draft"
    && expense.employeeId != null && String(row.employeeId) === String(expense.employeeId)
    && expense.currencyId != null && String(row.currencyId) === String(expense.currencyId))
}

/** Derive display totalAmount for Draft sheets whose stored totalAmount is 0 from linked expense lines. */
export function withDraftSheetTotalFallback<T extends ExpenseWorkflowRow>(
  sheet: T,
  expenses: readonly ExpenseWorkflowRow[],
): T {
  if (expenseSheetState.id(sheet.state) !== "Draft") return sheet
  const stored = sheet.totalAmount ?? sheet.total_amount
  if (stored != null && stored !== "" && (!Number.isFinite(Number(stored)) || Number(stored) !== 0)) {
    return sheet
  }
  const sheetId = sheet.id
  if (sheetId == null || sheetId === "") return sheet
  const linkedSum = expenses.reduce((sum, expense) => {
    const link = expense.sheetId ?? expense.sheet_id
    if (link == null || String(link) !== String(sheetId)) return sum
    const amount = Number(expense.totalAmount ?? expense.total_amount ?? 0)
    return Number.isFinite(amount) ? sum + amount : sum
  }, 0)
  if (linkedSum <= 0) return sheet
  return { ...sheet, totalAmount: linkedSum } as T
}

/** Report totals remain separate by currency; unknown currency/amount cannot become a dollar total. */
export function reportCurrencyTotals(rows: readonly ExpenseWorkflowRow[], codes: ReadonlyMap<string, string>, locale: string | undefined, unavailable: string) {
  if (rows.length === 0) return "—"
  const totals = new Map<string, number>()
  for (const row of rows) {
    const code = codes.get(String(row.currencyId))
    if (!code || !/^[A-Za-z]{3}$/.test(code) || row.totalAmount == null || row.totalAmount === "" || !Number.isFinite(Number(row.totalAmount))) return unavailable
    totals.set(code, (totals.get(code) ?? 0) + Number(row.totalAmount))
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) =>
    new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(amount),
  ).join(" · ")
}

/** Show candidates that satisfy the visible card-match contract; the reducer remains authoritative. */
export function cardMatchCandidates(rows: readonly ExpenseWorkflowRow[], line: ExpenseWorkflowRow) {
  return rows.filter(row => expenseVariantTag(row.paymentMode) === "CorporateCard"
    && row.currencyId != null && String(row.currencyId) === String(line.currencyId)
    && row.totalAmount != null && line.amount != null && Number.isFinite(Number(row.totalAmount)) && Number.isFinite(Number(line.amount))
    && Math.abs(Number(row.totalAmount) - Number(line.amount)) <= 0.05
    && (!line.merchantKey || !row.merchantKey || String(line.merchantKey) === String(row.merchantKey)))
}

export interface EmployeeNameRow {
  id?: unknown
  name?: unknown
  displayName?: unknown
  display_name?: unknown
  fullName?: unknown
  workEmail?: unknown
  work_email?: unknown
}

/** Map employee IDs to human-readable names; never synthesize raw numeric IDs as names. */
export function buildEmployeeNameMap(employees: readonly EmployeeNameRow[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const row of employees) {
    if (row.id == null) continue
    const label = String(row.name ?? row.displayName ?? row.display_name ?? row.fullName ?? row.workEmail ?? row.work_email ?? "").trim()
    if (label) map.set(String(row.id), label)
  }
  return map
}

export interface InboxItemDisplayContext {
  employeeNames: ReadonlyMap<string, string>
  currencyCodes: ReadonlyMap<string, string>
  companyCurrencyCode?: string
  locale?: string
  unknownEmployeeLabel: string
  amountUnavailableLabel: string
  dateUnavailableLabel: string
  sheetExpenses?: readonly ExpenseWorkflowRow[]
}

export interface InboxItemDisplay {
  title: string
  employeeName: string | null
  amountLabel: string
  dateLabel: string
  secondaryLabel: string | null
}

function formatInboxDate(value: unknown, locale: string | undefined): string | null {
  const parsed = formatTimestampLike(value)
  if (!parsed) return null
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(parsed)
}

function resolveSheetDateLabel(
  row: ExpenseWorkflowRow,
  sheetExpenses: readonly ExpenseWorkflowRow[] | undefined,
  locale: string | undefined,
): string | null {
  const direct = formatInboxDate(row.date ?? row.accountingDate ?? row.accounting_date, locale)
  if (direct) return direct
  if (row.id != null && sheetExpenses && sheetExpenses.length > 0) {
    const idStr = String(row.id)
    const dates = sheetExpenses
      .filter((expense) => String(expense.sheetId ?? expense.sheet_id ?? "") === idStr)
      .map((expense) => formatTimestampLike(expense.date))
      .filter((d): d is Date => d != null)
      .sort((a, b) => a.getTime() - b.getTime())
    if (dates.length > 0) {
      const first = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(dates[0]!)
      const last = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(dates[dates.length - 1]!)
      return first === last ? first : `${first} – ${last}`
    }
  }
  return formatInboxDate(row.createdAt ?? row.created_at, locale)
}

/**
 * Resolve prominent display fields (employee name, currency-formatted amount, date) for every
 * expense inbox row without exposing raw employee IDs or falling back to USD.
 */
export function resolveInboxItemDisplay(
  queue: ExpenseInboxQueue,
  row: ExpenseWorkflowRow,
  context: InboxItemDisplayContext,
): InboxItemDisplay {
  const id = String(row.id ?? "")
  const externalRef = String(row.externalRef ?? row.external_ref ?? "").trim()
  const merchantKey = String(row.merchantKey ?? row.merchant_key ?? "").trim()
  const rawName = String(row.name ?? "").trim()
  const title = queue === "unmatched-card"
    ? (merchantKey || externalRef || id)
    : (rawName || externalRef || id)
  const secondaryLabel = queue === "unmatched-card" && merchantKey && externalRef && merchantKey !== externalRef
    ? externalRef
    : null

  let employeeName: string | null = null
  if (queue === "to-approve" || queue === "missing-receipt") {
    const employeeId = row.employeeId ?? row.employee_id
    const resolved = employeeId != null ? context.employeeNames.get(String(employeeId))?.trim() : undefined
    employeeName = resolved || context.unknownEmployeeLabel
  }

  const rawAmount = queue === "unmatched-card"
    ? row.amount
    : (row.totalAmount ?? row.total_amount ?? row.amount)
  const hasRowCurrency = (row.currencyId ?? row.currency_id) != null && String(row.currencyId ?? row.currency_id).trim() !== ""
  const rowCurrencyCode = hasRowCurrency
    ? context.currencyCodes.get(String(row.currencyId ?? row.currency_id))
    : undefined
  const fallbackCompanyCurrencyId = row.companyCurrencyId ?? row.company_currency_id
  const effectiveCurrencyCode = hasRowCurrency
    ? resolveCurrencyCode(rowCurrencyCode)
    : resolveCurrencyCode(
      (fallbackCompanyCurrencyId != null ? context.currencyCodes.get(String(fallbackCompanyCurrencyId)) : undefined)
      ?? context.companyCurrencyCode,
    )
  const amountLabel = rawAmount != null && rawAmount !== "" && Number.isFinite(Number(rawAmount))
    ? formatCurrencyAmount(Number(rawAmount), effectiveCurrencyCode, { locale: context.locale })
    : context.amountUnavailableLabel

  const resolvedDate = queue === "to-approve"
    ? resolveSheetDateLabel(row, context.sheetExpenses, context.locale)
    : queue === "missing-receipt"
      ? formatInboxDate(row.date ?? row.createdAt ?? row.created_at, context.locale)
      : formatInboxDate(row.transactionDate ?? row.transaction_date ?? row.date ?? row.createDate ?? row.create_date, context.locale)

  return {
    title,
    employeeName,
    amountLabel,
    dateLabel: resolvedDate ?? context.dateUnavailableLabel,
    secondaryLabel,
  }
}
