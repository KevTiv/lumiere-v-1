import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import type { HistoryPeriod } from "@lumiere/erp-shared/history-period"
import { variantTag } from "@lumiere/erp-workflows"
import type { ResourceQueryRowMap } from "@lumiere/stdb/resource-reads"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { accountingDate, accountingHistory } from "../app/(modules)/accounting/accounting-history"
import { insightId, insightPanel } from "./insight-panel"

type Move = Pick<ResourceQueryRowMap["account-moves"], "id" | "companyId" | "name" | "state" | "date" | "companyCurrencyId">
type Line = Pick<ResourceQueryRowMap["account-move-lines"], "id" | "companyId" | "moveId" | "accountId" | "balance">
type Account = Pick<ResourceQueryRowMap["account-accounts"], "id" | "internalGroup">
type Shop = Pick<ResourceQueryRowMap["analytic-accounts"], "id" | "companyId" | "name">

export interface PostedActivityInput {
  companyId: number | bigint | string
  state: ModuleDataState
  moves: readonly Move[]
  lines: readonly Line[]
  accounts: readonly Account[]
  /** Shops and cost centres; without them the totals stand but there is no split. */
  shops: readonly Shop[]
}
export interface PostedActivityTotals { sales: number; costs: number; entries: number }
export interface PostedActivityMonth extends PostedActivityTotals { startMs: number; label: string }
/** `name` is null for entries that do not name exactly one shop. */
export interface PostedActivityShop extends PostedActivityTotals { id: string; name: string | null }

const TIME_ZONE = "UTC"
/** Imported amounts carry fractions below the currency's own decimals, so add exact millionths. */
const SCALE = 1_000_000

function units(value: unknown): bigint {
  const scaled = typeof value === "number" || (typeof value === "string" && value.trim() !== "")
    ? Math.round(Number(value) * SCALE) : Number.NaN
  if (!Number.isSafeInteger(scaled)) throw new Error("ledger amount unavailable")
  return BigInt(scaled)
}

class Tally {
  private sales = 0n
  private costs = 0n
  private readonly entries = new Set<string>()
  add(moveId: string, isSale: boolean, balance: bigint) {
    // Income is credited, so its ledger balance is negative.
    if (isSale) this.sales -= balance
    else this.costs += balance
    this.entries.add(moveId)
  }
  totals(): PostedActivityTotals {
    return { sales: Number(this.sales) / SCALE, costs: Number(this.costs) / SCALE, entries: this.entries.size }
  }
}

/**
 * The line list does not expose its analytic account, so an entry belongs to a shop when its name
 * contains that shop's full name. Naming several shops, or none, leaves it unassigned.
 */
export function shopMatcher(shops: readonly Shop[]): (entryName: string) => string {
  const candidates = shops.flatMap((shop) => {
    const id = insightId(shop.id)
    const name = String(shop.name ?? "").trim().toLowerCase()
    if (!id || !name) return []
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return [{ id, name, pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u") }]
  })
  return (entryName) => {
    const found = candidates.filter((shop) => shop.pattern.test(entryName.toLowerCase()))
    // "Zinia Market" also contains "Zinia"; the longer name is the one that was meant.
    const specific = found.filter((shop) => !found.some((other) => other.name !== shop.name && other.name.includes(shop.name)))
    return specific.length === 1 ? specific[0]!.id : ""
  }
}

/** Sales and costs in the ledger: every posted line on an income or expense account. */
export function buildPostedActivity(input: PostedActivityInput, period: HistoryPeriod = "all", now = new Date()) {
  return insightPanel(input.state, () => {
    const companyId = insightId(input.companyId)
    if (!companyId) throw new Error("company unavailable")
    const inCompany = (row: { companyId?: unknown }) => {
      const rowCompany = insightId(row.companyId)
      if (!rowCompany) throw new Error("row company unavailable")
      return rowCompany === companyId
    }
    const moves = new Map(input.moves.filter(inCompany).map((move) => [insightId(move.id), move]))
    // A field hidden by permissions arrives as undefined; an account without a group is null.
    const groups = new Map(input.accounts.filter((account) => account.internalGroup !== undefined).map((account) =>
      [insightId(account.id), variantTag(unwrapSome(account.internalGroup)).toLowerCase()]))
    const companyShops = input.shops.filter(inCompany)
    const shopOf = shopMatcher(companyShops)

    const currencies = new Set<string>()
    const rows = input.lines.filter(inCompany).flatMap((line) => {
      const move = moves.get(insightId(line.moveId))
      const group = groups.get(insightId(line.accountId))
      // A line that cannot be classified would silently lower the totals.
      if (!move || group === undefined) throw new Error("ledger source incomplete")
      if (group !== "income" && group !== "expense") return []
      const state = variantTag(move.state).toLowerCase()
      if (state !== "posted" && state !== "draft") return []
      const date = accountingDate(move.date, TIME_ZONE)
      if (date === null) throw new Error("entry date unavailable")
      currencies.add(insightId(move.companyCurrencyId))
      return [{ moveId: insightId(move.id), name: String(move.name ?? ""), date, posted: state === "posted", isSale: group === "income", balance: units(line.balance) }]
    })
    if (currencies.size > 1 || currencies.has("")) throw new Error("one company currency required")

    const postedDates = rows.flatMap((row) => row.posted && row.date <= now.getTime() ? [row.date] : [])
    const history = accountingHistory(period, now, TIME_ZONE, postedDates)
    // All history ends at the last posted entry, so old imports are not followed by empty years.
    const lastPosted = postedDates.reduce((latest, date) => Math.max(latest, date), 0)
    const buckets = period === "all" && lastPosted > 0
      ? accountingHistory(period, new Date(lastPosted), TIME_ZONE, postedDates).buckets : history.buckets
    const total = new Tally(), drafts = new Tally()
    const months = buckets.map((bucket) => ({ bucket, tally: new Tally() }))
    const shops = new Map<string, Tally>()
    for (const row of rows) {
      if (!history.contains(row.date)) continue
      if (!row.posted) { drafts.add(row.moveId, row.isSale, row.balance); continue }
      const shop = shopOf(row.name)
      if (!shops.has(shop)) shops.set(shop, new Tally())
      const month = months.find(({ bucket }) => row.date >= bucket.startMs && row.date < bucket.endMs)
      if (!month) throw new Error("entry outside the reporting calendar")
      for (const tally of [total, month.tally, shops.get(shop)!]) tally.add(row.moveId, row.isSale, row.balance)
    }
    const shopNames = new Map(companyShops.map((shop) => [insightId(shop.id), String(shop.name)]))
    return {
      hasActivity: rows.length > 0,
      currencyId: [...currencies][0] ?? "",
      posted: total.totals(),
      drafts: drafts.totals(),
      months: months.map(({ bucket, tally }): PostedActivityMonth => ({ startMs: bucket.startMs, label: bucket.label, ...tally.totals() })),
      shops: companyShops.length === 0 ? [] : [...shops]
        .map(([id, tally]): PostedActivityShop => ({ id, name: shopNames.get(id) ?? null, ...tally.totals() }))
        .sort((a, b) => Number(a.name === null) - Number(b.name === null) || b.sales - a.sales || b.costs - a.costs),
    }
  })
}
