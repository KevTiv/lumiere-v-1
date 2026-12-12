import { historyDateAt, isHistoryTimestampInRange } from "@lumiere/erp-shared/history-period"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { isSaleOrderConfirmed, variantTag } from "@lumiere/erp-workflows"
import { moduleHistoryTimestampMs, type ModuleHistoryFilter } from "@lumiere/ui/lib/module-history-filter"

interface ScopedRow {
  id?: unknown
  companyId?: unknown
  organizationId?: unknown
}
interface Order extends ScopedRow {
  dateOrder?: unknown
  partnerId?: unknown
  state?: unknown
  commitmentDate?: unknown
}
interface DeliveryLine extends ScopedRow {
  orderId?: unknown
  productUomQty?: unknown
  qtyDelivered?: unknown
  isService?: unknown
  isDownpayment?: unknown
  displayType?: unknown
  isExpense?: unknown
  isDelivered?: unknown
  state?: unknown
}
export interface CustomerActivityInput {
  orgId: bigint
  companyId: bigint
  orders: readonly Order[]
  lines: readonly DeliveryLine[] | null
  contacts: readonly (ScopedRow & { name?: unknown })[]
  history: ModuleHistoryFilter
}

interface Purchase {
  id: string
  partner: string
  at: number
  due: number | null
}

export function customerActivity(
  { orgId, companyId, orders, contacts, lines, history }: CustomerActivityInput,
  now: number,
) {
  if (orgId <= 0n || companyId <= 0n || history.status === "invalid") return null
  const timeZone = history.status === "active" ? history.timeZone : "UTC"
  const scoped = (row: ScopedRow) =>
    parseStrictU64(row.companyId) === companyId && parseStrictU64(row.organizationId) === orgId
  const names = new Map<string, string>()
  for (const contact of contacts) {
    const id = parseStrictU64(contact.id)
    if (scoped(contact) && id && typeof contact.name === "string" && contact.name.trim()) {
      names.set(String(id), contact.name.trim())
    }
  }
  const open = new Set<string>()
  for (const line of lines ?? []) {
    const order = parseStrictU64(line.orderId)
    if (
      !order ||
      !scoped(line) ||
      line.isService !== false ||
      line.isDownpayment !== false ||
      line.displayType != null ||
      line.isExpense === true ||
      line.isDelivered === true ||
      !["Draft", "Confirmed", "Done"].includes(variantTag(line.state))
    )
      continue
    const { productUomQty: ordered, qtyDelivered: delivered } = line
    if (
      typeof ordered === "number" &&
      typeof delivered === "number" &&
      Number.isFinite(ordered) &&
      delivered >= 0 &&
      delivered < ordered
    )
      open.add(String(order))
  }

  const byCustomer = new Map<string, Purchase[]>()
  const seen = new Set<string>()
  const overdue: Purchase[] = []
  const today = historyDateAt(now, timeZone)
  for (const order of orders) {
    if (!scoped(order) || !isSaleOrderConfirmed({ state: order.state })) continue
    const id = parseStrictU64(order.id)
    const partner = parseStrictU64(order.partnerId)
    const at = moduleHistoryTimestampMs(order.dateOrder, timeZone, "microseconds")
    if (!id || !partner || at == null || at > now) continue
    if (history.status === "active" && !isHistoryTimestampInRange(at, history.bounds)) continue
    if (seen.has(String(id))) return null
    seen.add(String(id))
    const due = moduleHistoryTimestampMs(order.commitmentDate, timeZone, "microseconds")
    const row = { id: String(id), partner: String(partner), at, due }
    const group = byCustomer.get(row.partner) ?? []
    group.push(row)
    byCustomer.set(row.partner, group)
    if (due != null && historyDateAt(due, timeZone) < today && open.has(row.id)) overdue.push(row)
  }
  const repeats = [...byCustomer.values()]
    .flatMap((group) => {
      if (group.length < 2) return []
      group.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
      const [latest, prior] = [group[0]!, group[1]!]
      const date = (order: Purchase) => Date.parse(historyDateAt(order.at, timeZone))
      return [{ latest, prior, days: (date(latest) - date(prior)) / 86_400_000 }]
    })
    .sort((a, b) => b.latest.at - a.latest.at)
  return { timeZone, names, repeats, overdue: overdue.sort((a, b) => a.due! - b.due!) }
}
