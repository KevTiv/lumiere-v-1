/**
 * Pure data behind the Reports dashboard finance charts: a P&L trend and expense breakdown from
 * posted journal lines in company currency.
 */
import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { variantTag } from "@lumiere/erp-workflows"
import type {
  AccountAccountQueryRow,
  AccountMoveLineQueryRow,
  ResourceQueryRowMap,
} from "@lumiere/stdb/resource-reads"
import type { RankedBarItem } from "@lumiere/ui"
import { monthBuckets, type ChartDatum } from "@lumiere/ui/lib/chart-format"
import { percentChange } from "@lumiere/ui/lib/dashboard-time-range"
import {
  timestampMs,
  type MsRange,
} from "../accounting/accounting-dashboard-charts"

type PlGroup = "income" | "expense" | "other"

/** The P&L side of a journal line: its own group snapshot, else the account's group. */
export function lineGroup(
  line: AccountMoveLineQueryRow,
  accountsById: ReadonlyMap<string, AccountAccountQueryRow>,
): PlGroup {
  const raw = line.accountInternalGroup ?? variantTag(accountsById.get(String(line.accountId ?? ""))?.internalGroup)
  const group = String(raw ?? "").toLowerCase()
  if (group === "income") return "income"
  if (group === "expense") return "expense"
  return "other"
}

function linePosted(line: AccountMoveLineQueryRow): boolean {
  return accountMoveState.id(line.parentState) === "Posted"
}

/** Debit minus credit; uses `balance` when present. */
function lineBalance(line: AccountMoveLineQueryRow): number {
  const balance = line.balance ?? Number(line.debit ?? 0) - Number(line.credit ?? 0)
  return Number.isFinite(balance) ? balance : 0
}

/** Income, expenses and net margin per month from posted journal lines. */
export function profitAndLossByMonth(
  lines: readonly AccountMoveLineQueryRow[],
  accountsById: ReadonlyMap<string, AccountAccountQueryRow>,
  now: Date,
  months = 12,
  locale?: string,
): ChartDatum[] {
  const buckets = monthBuckets(months, now, locale)
  const totals = buckets.map(() => ({ revenue: 0, expenses: 0 }))
  for (const line of lines) {
    if (!linePosted(line)) continue
    const ms = timestampMs(line.date)
    if (ms == null) continue
    const index = buckets.findIndex((bucket) => ms >= bucket.startMs && ms <= bucket.endMs)
    if (index < 0) continue
    const group = lineGroup(line, accountsById)
    // Income accounts carry credit balances, expense accounts debit balances.
    if (group === "income") totals[index]!.revenue -= lineBalance(line)
    else if (group === "expense") totals[index]!.expenses += lineBalance(line)
  }
  return buckets.map((bucket, index) => {
    const revenue = Math.round(totals[index]!.revenue)
    const expenses = Math.round(totals[index]!.expenses)
    const margin = revenue !== 0 ? Math.round(((revenue - expenses) / revenue) * 1000) / 10 : 0
    return { month: bucket.label, revenue, expenses, margin }
  })
}

/** Spend per expense account in a period, with the change against the previous period. */
export function expenseBreakdown(
  lines: readonly AccountMoveLineQueryRow[],
  accountsById: ReadonlyMap<string, AccountAccountQueryRow>,
  current: MsRange,
  previous: MsRange,
): RankedBarItem[] {
  const now = new Map<string, number>()
  const before = new Map<string, number>()
  for (const line of lines) {
    if (!linePosted(line) || lineGroup(line, accountsById) !== "expense") continue
    const ms = timestampMs(line.date)
    if (ms == null) continue
    const account = accountsById.get(String(line.accountId ?? ""))
    const label = account ? [account.code, account.name].filter(Boolean).join(" ") : `Account #${String(line.accountId ?? "?")}`
    if (ms >= current.startMs && ms <= current.endMs) now.set(label, (now.get(label) ?? 0) + lineBalance(line))
    else if (ms >= previous.startMs && ms <= previous.endMs) before.set(label, (before.get(label) ?? 0) + lineBalance(line))
  }
  return [...now.entries()].map(([label, value]) => ({
    label,
    value: Math.round(value),
    change: percentChange(value, before.get(label) ?? 0),
  }))
}

export type BankStatementQueryRow = ResourceQueryRowMap["bank-statements"]

export interface CashRunwayResult {
  cashBalance: number
  monthlyNetBurn: number
  outflows90d: number
  /** Remaining months of runway when net burn is positive; null when net cash flow is non-negative. */
  months: number | null
  bankAccounts: number
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === "") return null
  const numeric = typeof value === "number" ? value : Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

function isLiquidityAccount(account: AccountAccountQueryRow | undefined): boolean {
  if (!account) return false
  if (account.isBankAccount === true) return true
  const internalType = variantTag(account.internalType).toLowerCase()
  return internalType === "liquidity"
}

/**
 * Compute cash runway from the latest non-cancelled bank statement closing balance
 * (`balanceEndReal ?? balanceEnd`) per bank journal divided by average monthly net cash
 * burn over the last 90 days. Returns null when bank closing balances or burn evidence
 * are unavailable.
 */
export function cashRunway(
  bankStatements: readonly BankStatementQueryRow[],
  lines: readonly AccountMoveLineQueryRow[],
  accountsById: ReadonlyMap<string, AccountAccountQueryRow>,
  now: Date,
  currencyId?: string,
): CashRunwayResult | null {
  const nowMs = now.getTime()
  const latestByJournal = new Map<string, { at: number; id: bigint; closing: number }>()
  for (const statement of bankStatements) {
    const state = variantTag(statement.state).toLowerCase()
    if (state === "cancel" || state === "cancelled") continue
    if (currencyId && statement.currencyId != null && String(statement.currencyId) !== currencyId) continue
    const journalId = statement.journalId != null ? String(statement.journalId) : ""
    if (!journalId) continue
    const at = timestampMs(statement.date)
    if (at == null || at > nowMs) continue
    const closing = finiteNumber(statement.balanceEndReal) ?? finiteNumber(statement.balanceEnd)
    if (closing == null) continue
    const id = typeof statement.id === "bigint" ? statement.id : BigInt(String(statement.id ?? 0))
    const current = latestByJournal.get(journalId)
    if (!current || at > current.at || (at === current.at && id > current.id)) {
      latestByJournal.set(journalId, { at, id, closing })
    }
  }
  if (latestByJournal.size === 0) return null

  let cashBalance = 0
  for (const entry of latestByJournal.values()) {
    cashBalance += entry.closing
  }

  const windowStartMs = nowMs - 90 * 86_400_000
  let plOutflows = 0
  let plInflows = 0
  let plLineCount = 0
  let bankOutflows = 0
  let bankInflows = 0
  let bankLineCount = 0

  for (const line of lines) {
    if (!linePosted(line)) continue
    const ms = timestampMs(line.date)
    if (ms == null || ms < windowStartMs || ms > nowMs) continue
    const group = lineGroup(line, accountsById)
    if (group === "expense") {
      plOutflows += lineBalance(line)
      plLineCount += 1
    } else if (group === "income") {
      plInflows += -lineBalance(line)
      plLineCount += 1
    } else if (isLiquidityAccount(accountsById.get(String(line.accountId ?? "")))) {
      const credit = finiteNumber(line.credit) ?? 0
      const debit = finiteNumber(line.debit) ?? 0
      bankOutflows += credit
      bankInflows += debit
      bankLineCount += 1
    }
  }

  const hasPlEvidence = plLineCount > 0 && (plOutflows > 0 || plInflows > 0)
  const hasBankEvidence = bankLineCount > 0 && (bankOutflows > 0 || bankInflows > 0)
  if (!hasPlEvidence && !hasBankEvidence) return null

  const outflows90d = hasPlEvidence ? Math.max(0, plOutflows) : Math.max(0, bankOutflows)
  const inflows90d = hasPlEvidence ? Math.max(0, plInflows) : Math.max(0, bankInflows)
  const monthlyNetBurn = (outflows90d - inflows90d) / 3
  const months = monthlyNetBurn > 0 ? Math.max(0, cashBalance / monthlyNetBurn) : null

  return {
    cashBalance,
    monthlyNetBurn,
    outflows90d,
    months,
    bankAccounts: latestByJournal.size,
  }
}
