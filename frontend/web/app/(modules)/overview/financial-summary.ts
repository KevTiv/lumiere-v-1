import { createHistoryBuckets, resolveHistoryPeriod, type HistoryPeriod, type HistoryPeriodOptions } from "@lumiere/erp-shared/history-period"
import { moduleHistoryDateValue, moduleHistoryTimestampMs } from "@lumiere/ui/lib/module-history-filter"
import { overdueInvoiceInputsComplete } from "../../../lib/owner-queues"
import { variantTag } from "@lumiere/erp-workflows"
import { resourceStatusLabel, type OverviewResourceStatus } from "./resource-state"

/** Only projected fields used by the owner overview; missing financial values stay unknown. */
export interface OverviewFinancialRow {
  state?: unknown
  moveType?: unknown
  move_type?: unknown
  currencyId?: unknown
  currency_id?: unknown
  amountTotal?: unknown
  amount_total?: unknown
  amountResidual?: unknown
  amount_residual?: unknown
  invoiceDateDue?: unknown
  dateOrder?: unknown
  date_order?: unknown
  createDate?: unknown
  writeDate?: unknown
}

export function confirmedOrder(row: OverviewFinancialRow): boolean {
  return ["sale", "done"].includes(variantTag(row.state).toLowerCase())
}

export function orderDate(row: OverviewFinancialRow, timeZone = "UTC"): Date | null {
  const ms = moduleHistoryTimestampMs(moduleHistoryDateValue(row, "dateOrder"), timeZone)
  return ms === null ? null : new Date(Math.floor(ms))
}

/** Required eligibility fields cannot be redacted into a reassuring zero-valued queue. */
export function overviewFinancialInputsComplete(rows: readonly OverviewFinancialRow[], kind: "orders" | "invoices"): boolean {
  if (kind === "invoices") return overdueInvoiceInputsComplete(rows)
  return rows.every((row) => Boolean(variantTag(row.state)) && (!confirmedOrder(row) || orderDate(row) != null))
}

/** No FX conversion is implied: every amount is kept in its explicit transaction currency. */
export function overviewMoneySummary(
  rows: readonly OverviewFinancialRow[],
  currencies: ReadonlyMap<string, string>,
  amount: "amountTotal" | "amountResidual",
  locale: string,
): string | null {
  const totals = new Map<string, number>()
  const snakeAmount = amount === "amountTotal" ? "amount_total" : "amount_residual"
  for (const row of rows) {
    const code = currencies.get(String(row.currencyId ?? row.currency_id ?? ""))
    const value = row[amount] ?? row[snakeAmount]
    if (!code || !/^[A-Z]{3}$/.test(code) || value == null || value === "" || !Number.isFinite(Number(value))) return null
    const total = (totals.get(code) ?? 0) + Number(value)
    if (!Number.isFinite(total)) return null
    totals.set(code, total)
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) =>
    new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(value),
  ).join(" · ")
}

/** The same selected calendar period drives both metrics and the adaptive trend. */
export function confirmedOrderTrend(
  rows: readonly OverviewFinancialRow[],
  now: Date,
  locale: string,
  period: HistoryPeriod = "180d",
  options: Omit<HistoryPeriodOptions, "now"> = {},
) {
  const bounds = resolveHistoryPeriod(period, { ...options, now })
  const dates = rows.filter(confirmedOrder).map((row) => orderDate(row, options.timeZone)).filter((date): date is Date => date != null)
    .map((date) => date.getTime())
    .filter((time) => (bounds.startMs === null || time >= bounds.startMs) && (bounds.endMs === null || time < bounds.endMs))
  // Drawing extents come from these records only; the source-history API owns coverage totals.
  const extent = dates.reduce((result, time) => ({
    startMs: result.startMs === null ? time : Math.min(result.startMs, time),
    endMs: result.endMs === null ? time + 1 : Math.max(result.endMs, time + 1),
  }), { ...bounds })
  return createHistoryBuckets(extent, { timeZone: options.timeZone, locale, maxBuckets: 36 }).map((bucket) => ({
    label: bucket.label,
    value: dates.filter((time) => time >= bucket.startMs && time < bucket.endMs).length,
  }))
}

export type OverviewExportGate =
  | { allowed: true }
  | { allowed: false; reason: string; incompleteSources: string[] }

export interface OverviewExportGateInput {
  readonly invalidPeriod: boolean
  readonly companyReady: boolean
  readonly resourceStates: Readonly<Record<string, OverviewResourceStatus>>
  readonly ordersComplete: boolean
  readonly invoicesComplete: boolean
  readonly orderTotalAvailable: boolean
  readonly overdueTotalAvailable: boolean
  readonly tasksComplete: boolean
  readonly lowStockIncomplete: boolean
  readonly expenseApprovalsScopeIncomplete: boolean
}

/** Never silently export an Operations Overview with loading, denied, unavailable, or incomplete figures. */
export function overviewExportGate(input: OverviewExportGateInput): OverviewExportGate {
  if (input.invalidPeriod) {
    return {
      allowed: false,
      reason: "Export is blocked while the selected date range is invalid.",
      incompleteSources: ["date-range"],
    }
  }
  if (!input.companyReady) {
    return {
      allowed: false,
      reason: "Select an operating company before exporting.",
      incompleteSources: ["company"],
    }
  }
  const incompleteSources: string[] = []
  for (const [resource, status] of Object.entries(input.resourceStates)) {
    const label = resourceStatusLabel(status)
    if (label) incompleteSources.push(`${resource} (${label})`)
  }
  if (!input.ordersComplete || !input.orderTotalAvailable) incompleteSources.push("sale-orders (incomplete fields)")
  if (!input.invoicesComplete || !input.overdueTotalAvailable) incompleteSources.push("account-moves (incomplete fields)")
  if (!input.tasksComplete) incompleteSources.push("tasks (incomplete fields)")
  if (input.lowStockIncomplete) incompleteSources.push("stock-quants (incomplete stock)")
  if (input.expenseApprovalsScopeIncomplete) incompleteSources.push("expense-sheets-to-approve (scope unavailable)")
  if (incompleteSources.length > 0) {
    return {
      allowed: false,
      reason: `Export is blocked because required sources are incomplete: ${incompleteSources.join(", ")}.`,
      incompleteSources,
    }
  }
  return { allowed: true }
}
