import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import type { HistoryPeriod } from "@lumiere/erp-shared/history-period"
import { variantTag } from "@lumiere/erp-workflows"
import type { ResourceQueryRowMap } from "@lumiere/stdb/resource-reads"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { accountingDate, accountingHistory } from "../app/(modules)/accounting/accounting-history"
import { insightId, insightPanel } from "./insight-panel"

/** One line of an imported shop report, exactly as the report recorded it. */
export interface ShopRecord {
  id: string
  kind: string
  label: string
  category: string | null
  method: string | null
  shop: string
  from: string
  through: string
  amount: number
  confirmed: boolean
}
export interface ShopBalance { id: string; kind: string; party: string; asOf: string; amount: number }
export interface ShopCustomerSale { id: string; customer: string; from: string; through: string; amount: number }
export interface ShopRecords {
  records: readonly ShopRecord[]
  balances: readonly ShopBalance[]
  customerSales: readonly ShopCustomerSale[]
}

type Move = Pick<ResourceQueryRowMap["account-moves"], "id" | "companyId" | "state" | "date" | "companyCurrencyId" | "metadata">
type Line = Pick<ResourceQueryRowMap["account-move-lines"], "id" | "companyId" | "moveId" | "accountId" | "balance">
type Account = Pick<ResourceQueryRowMap["account-accounts"], "id" | "internalGroup" | "name">

export interface ShopRecordsInput {
  companyId: number | bigint | string
  state: ModuleDataState
  moves: readonly Move[]
  lines: readonly Line[]
  accounts: readonly Account[]
  source: ShopRecords
}

/** Where the money from sales went. `cash` includes `assumedCash`. */
export interface ShopMoney {
  sales: number
  momo: number
  bank: number
  cash: number
  assumedCash: number
  expenses: number
  credit: number
  difference: number
}
export type ShopExpenseKey = "electricity" | "fuel" | "transport" | "parking" | "water" | "other" | "notItemised"
export interface ShopExpense { id: string; key: ShopExpenseKey | null; name: string; amount: number }
export interface ShopParty { id: string; name: string; amount: number }

const TIME_ZONE = "UTC"
/** Reports carry at most three decimals; whole thousandths keep the sums exact. */
const SCALE = 1000
const DATE = /^\d{4}-\d{2}-\d{2}$/

function thousandths(value: unknown): number {
  const scaled = typeof value === "number" || (typeof value === "string" && value.trim() !== "")
    ? Math.round(Number(value) * SCALE) : Number.NaN
  if (!Number.isSafeInteger(scaled)) throw new Error("shop amount unavailable")
  return scaled
}

interface WireBody { organizationId?: unknown; companyId?: unknown; records?: unknown; balances?: unknown; customerSales?: unknown }
interface WireFact {
  id?: unknown; kind?: unknown; label?: unknown; category?: unknown; method?: unknown; shop?: unknown
  from?: unknown; through?: unknown; amount?: unknown; confirmed?: unknown; party?: unknown; asOf?: unknown; customer?: unknown
}
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value)
const optional = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null

/** The server's scope must match. A source figure that is not a number or date is skipped: it can never be a total. */
export function parseShopRecords(value: unknown, scope: { organizationId: number; companyId: number | bigint }): ShopRecords {
  const body: WireBody = isObject(value) ? value : {}
  if (body.organizationId !== String(scope.organizationId) || body.companyId !== String(scope.companyId)
    || !Array.isArray(body.records) || !Array.isArray(body.balances) || !Array.isArray(body.customerSales)) {
    throw new Error("Shop records returned incomplete or out-of-scope data.")
  }
  const facts = (rows: unknown[]) => rows.flatMap((row) => {
    const fact: WireFact = isObject(row) ? row : {}
    const id = optional(fact.id)
    const amount = typeof fact.amount === "string" && fact.amount.trim() ? Number(fact.amount) : Number.NaN
    return id && Number.isFinite(amount) && amount > 0 ? [{ ...fact, id, amount }] : []
  })
  const period = (fact: WireFact) => {
    const from = optional(fact.from), through = optional(fact.through)
    return from && through && DATE.test(from) && DATE.test(through) ? { from, through } : null
  }
  return {
    records: facts(body.records).flatMap((fact) => {
      const dates = period(fact), shop = optional(fact.shop)
      return dates && shop ? [{
        id: fact.id, amount: fact.amount, ...dates, shop, kind: optional(fact.kind) ?? "", label: optional(fact.label) ?? "",
        category: optional(fact.category), method: optional(fact.method), confirmed: fact.confirmed === true,
      }] : []
    }),
    balances: facts(body.balances).flatMap((fact) => {
      const asOf = optional(fact.asOf)
      const party = optional(fact.party) ?? optional(fact.label)?.replace(/\s+—\s+\d{4}-\d{2}-\d{2}$/, "")
      return asOf && DATE.test(asOf) && party ? [{ id: fact.id, amount: fact.amount, asOf, party, kind: optional(fact.kind) ?? "" }] : []
    }),
    customerSales: facts(body.customerSales).flatMap((fact) => {
      const dates = period(fact), customer = optional(fact.customer)
      return dates && customer ? [{ id: fact.id, amount: fact.amount, ...dates, customer }] : []
    }),
  }
}

type RecordRole = "due" | "difference" | "momo" | "bank" | "cash" | "handover" | "credit" | "expense"

const wording = (label: string) => label.split("|")[0]!.trim().toUpperCase().replace(/\s+/g, " ")
const NOT_ITEMISED = /^(AUTRES )?(DEPAN[SC]ES?|EXPENSES?)$/

/**
 * What a report line says happened to the money. The reports use one vocabulary: plain "VERSEMENT"
 * (spelled several ways) is what the shop owed after expenses, while "VERSEMENT HQ", MoMo and BK
 * lines are how that same money was handed over, and "DIFFERENCE" is what was missing. Adding the
 * amount due to the hand-over would count the money twice.
 */
export function shopRecordRole(record: Pick<ShopRecord, "kind" | "label" | "method">, isParty: (name: string) => boolean): RecordRole | null {
  const words = wording(record.label)
  if (/^DIFF/.test(words)) return "difference"
  if (/\bCHARGES?\b/.test(words)) return "expense"
  if (/\bMOMO\b/.test(words) || record.method === "mobile_money") return "momo"
  if (/\b(BK|BANK)\b/.test(words)) return "bank"
  if (/^V[A-Z]*SEMENT$/.test(words)) return "due"
  if (/\bCASH\b/.test(words)) return "cash"
  if (/V[A-Z]*SEMENT/.test(words)) return "handover"
  if (/^CREDI/.test(words) || /\d\s*KGS?\b/.test(words)) return "credit"
  if (NOT_ITEMISED.test(words)) return "expense"
  if (record.kind !== "expense") return null
  // An expense line that only names a customer or another shop is goods given out, not a cost.
  return isParty(words) ? "credit" : "expense"
}

function expenseKey(record: ShopRecord): ShopExpenseKey {
  if (NOT_ITEMISED.test(wording(record.label))) return "notItemised"
  switch (record.category) {
    case "electricity": case "fuel": case "transport": case "parking": case "water": return record.category
    default: return "other"
  }
}

interface WireMetadata { resolved_location?: unknown; reporting_period?: unknown }
interface WirePeriod { start?: unknown; end?: unknown }
/** Imported sales entries keep the shop and dates of the report they came from. */
function reportOf(metadata: unknown): string | null {
  const raw = unwrapSome(metadata)
  if (typeof raw !== "string") return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  const value: WireMetadata = isObject(parsed) ? parsed : {}
  const period: WirePeriod = isObject(value.reporting_period) ? value.reporting_period : {}
  return typeof value.resolved_location === "string" && typeof period.start === "string" && typeof period.end === "string"
    ? reportKey(value.resolved_location, period.start, period.end) : null
}
const reportKey = (shop: string, from: string, through: string) => `${shop.trim().toUpperCase()}|${from}|${through}`

const noMoney = (): ShopMoney => ({ sales: 0, momo: 0, bank: 0, cash: 0, assumedCash: 0, expenses: 0, credit: 0, difference: 0 })
function add(target: ShopMoney, value: ShopMoney) {
  target.sales += value.sales; target.momo += value.momo; target.bank += value.bank; target.cash += value.cash
  target.assumedCash += value.assumedCash; target.expenses += value.expenses; target.credit += value.credit; target.difference += value.difference
}
const major = (value: ShopMoney): ShopMoney => ({
  sales: value.sales / SCALE, momo: value.momo / SCALE, bank: value.bank / SCALE, cash: value.cash / SCALE,
  assumedCash: value.assumedCash / SCALE, expenses: value.expenses / SCALE, credit: value.credit / SCALE, difference: value.difference / SCALE,
})

/**
 * Explains posted shop sales with the notes of the same shop and dates. Only reports whose sales are
 * posted count: other versions of a report overlap them and would repeat the same money.
 */
export function buildShopRecords(input: ShopRecordsInput, period: HistoryPeriod = "all", now = new Date()) {
  return insightPanel(input.state, () => {
    const companyId = insightId(input.companyId)
    if (!companyId) throw new Error("company unavailable")
    const inCompany = (row: { companyId?: unknown }) => {
      const rowCompany = insightId(row.companyId)
      if (!rowCompany) throw new Error("row company unavailable")
      return rowCompany === companyId
    }
    const posted = new Map(input.moves.filter(inCompany).flatMap((move) => {
      if (variantTag(move.state).toLowerCase() !== "posted") return []
      const date = accountingDate(move.date, TIME_ZONE)
      if (date === null) throw new Error("entry date unavailable")
      return [[insightId(move.id), { date, report: reportOf(move.metadata), currency: insightId(move.companyCurrencyId) }] as const]
    }))
    const accounts = new Map(input.accounts.filter((account) => account.internalGroup !== undefined).map((account) =>
      [insightId(account.id), { group: variantTag(unwrapSome(account.internalGroup)).toLowerCase(), name: String(account.name ?? "") }]))

    const reports = new Map<string, { date: number; sales: number }>()
    const ledgerCosts: Array<{ accountId: string; name: string; date: number; amount: number }> = []
    const currencies = new Set<string>()
    for (const line of input.lines) {
      if (!inCompany(line)) continue
      const move = posted.get(insightId(line.moveId))
      if (!move) continue
      const account = accounts.get(insightId(line.accountId))
      if (!account) throw new Error("ledger source incomplete")
      if (account.group === "expense") {
        currencies.add(move.currency)
        ledgerCosts.push({ accountId: insightId(line.accountId), name: account.name, date: move.date, amount: thousandths(line.balance) })
      } else if (account.group === "income" && move.report) {
        currencies.add(move.currency)
        const report = reports.get(move.report) ?? { date: move.date, sales: 0 }
        report.sales -= thousandths(line.balance)
        reports.set(move.report, report)
      }
    }
    if (currencies.size > 1 || currencies.has("")) throw new Error("one company currency required")

    const parties = [...input.source.balances.map((balance) => balance.party), ...input.source.customerSales.map((sale) => sale.customer),
      ...input.source.records.map((record) => record.shop)].map((name) => name.trim().toUpperCase())
    const names = new Set(parties)
    // Reports shorten names: "ST FAMILLE" is "ST FAMILLE HOTEL".
    const isParty = (name: string) => names.has(name) || (name.length >= 5 && parties.some((party) => party.startsWith(`${name} `)))

    interface Notes { due: number; money: ShopMoney; expenses: Map<ShopExpenseKey, number>; confirmed: number; count: number }
    const notes = new Map<string, Notes>()
    const seen = new Set<string>()
    for (const record of input.source.records) {
      const key = reportKey(record.shop, record.from, record.through)
      const role = reports.has(key) ? shopRecordRole(record, isParty) : null
      if (!role) continue
      const amount = thousandths(record.amount)
      // The same line often survives in several copies of one report.
      const identity = `${key}|${role}|${role === "expense" || role === "credit" ? wording(record.label) : ""}|${amount}`
      if (seen.has(identity)) continue
      seen.add(identity)
      const entry = notes.get(key) ?? { due: 0, money: noMoney(), expenses: new Map(), confirmed: 0, count: 0 }
      notes.set(key, entry)
      entry.count += 1
      if (record.confirmed) entry.confirmed += 1
      if (role === "due") entry.due = Math.max(entry.due, amount)
      else if (role === "expense") {
        const category = expenseKey(record)
        entry.money.expenses += amount
        entry.expenses.set(category, (entry.expenses.get(category) ?? 0) + amount)
      } else if (role === "handover") {
        // Handed over without saying how: cash, like everything else the report does not name.
        entry.money.cash += amount
        entry.money.assumedCash += amount
      } else entry.money[role] += amount
    }

    const dates = [...reports.values()].map((report) => report.date).filter((date) => date <= now.getTime())
    const history = accountingHistory(period, now, TIME_ZONE, dates)
    const last = dates.reduce((latest, date) => Math.max(latest, date), 0)
    const buckets = period === "all" && last > 0 ? accountingHistory(period, new Date(last), TIME_ZONE, dates).buckets : history.buckets
    const total = noMoney()
    const months = buckets.map((bucket) => ({ bucket, money: noMoney() }))
    const shops = new Map<string, ShopMoney>()
    const shopExpenses = new Map<ShopExpenseKey, number>()
    let covered = 0, periods = 0, noteCount = 0, confirmed = 0
    for (const [key, report] of reports) {
      if (!history.contains(report.date) || report.sales <= 0) continue
      periods += 1
      const entry = notes.get(key)
      const handedOver = entry ? entry.money.momo + entry.money.bank + entry.money.cash : 0
      // Without any payment note there is nothing to say about how the money moved.
      if (!entry || (handedOver === 0 && entry.due === 0)) continue
      covered += 1
      noteCount += entry.count
      confirmed += entry.confirmed
      const known = handedOver + entry.money.expenses + entry.money.credit + entry.money.difference
      // Money the report does not mark as MoMo or bank is taken to be cash.
      const unstated = Math.max(0, report.sales - known)
      const money = { ...entry.money, sales: report.sales, assumedCash: entry.money.assumedCash + unstated, cash: entry.money.cash + unstated }
      const month = months.find(({ bucket }) => report.date >= bucket.startMs && report.date < bucket.endMs)
      if (!month) throw new Error("report outside the reporting calendar")
      const shop = key.split("|")[0]!
      if (!shops.has(shop)) shops.set(shop, noMoney())
      for (const target of [total, month.money, shops.get(shop)!]) add(target, money)
      for (const [category, amount] of entry.expenses) shopExpenses.set(category, (shopExpenses.get(category) ?? 0) + amount)
    }

    const costs = new Map<string, { name: string; amount: number }>()
    for (const cost of ledgerCosts) {
      if (!history.contains(cost.date)) continue
      const account = costs.get(cost.accountId) ?? { name: cost.name, amount: 0 }
      account.amount += cost.amount
      costs.set(cost.accountId, account)
    }
    // Electricity was imported from these same reports into the ledger, so the ledger figure stands alone.
    if (ledgerCosts.some((cost) => /electric/i.test(cost.name))) shopExpenses.delete("electricity")
    const expenses: ShopExpense[] = [
      ...[...costs].map(([id, cost]) => ({ id: `account-${id}`, key: null, name: cost.name, amount: cost.amount / SCALE })),
      ...[...shopExpenses].map(([key, amount]) => ({ id: key, key, name: key, amount: amount / SCALE })),
    ].filter((expense) => expense.amount !== 0).sort((a, b) => b.amount - a.amount)

    const asOf = input.source.balances.reduce((latest, balance) => balance.asOf > latest ? balance.asOf : latest, "")
    const party = (kinds: readonly string[]): ShopParty[] => input.source.balances
      .filter((balance) => balance.asOf === asOf && kinds.includes(balance.kind.toLowerCase()))
      .map(({ id, party: name, amount }) => ({ id, name, amount })).sort((a, b) => b.amount - a.amount)
    return {
      currencyId: [...currencies][0] ?? "",
      covered, periods,
      /** Share of the notes used that a person has already confirmed. */
      confirmedShare: noteCount === 0 ? null : confirmed / noteCount,
      total: major(total),
      months: months.map(({ bucket, money }) => ({ startMs: bucket.startMs, label: bucket.label, ...major(money) })),
      shops: [...shops].map(([name, money]) => ({ name, ...major(money) })).sort((a, b) => b.sales - a.sales),
      expenses,
      balances: asOf ? { asOf, customers: party(["customer", "older customer"]), suppliers: party(["supplier"]) } : null,
      customerSales: [...input.source.customerSales].sort((a, b) => b.amount - a.amount),
    }
  })
}
