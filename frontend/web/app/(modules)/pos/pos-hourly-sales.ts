import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { variantTag } from "@lumiere/erp-workflows"
import { stdbTimestampToDate } from "@lumiere/erp-shared/timestamp-values"
import { kpiDate } from "@lumiere/ui/lib/kpi-tiles"
import type { PosOrderRow } from "@lumiere/query-hooks/hooks/pos-orders-pages"

export function posOrderDate(value: unknown): Date | null {
  const date = stdbTimestampToDate(value) ?? kpiDate(value)
  return date && Number.isFinite(date.getTime()) && date.getTime() > 0 ? date : null
}

type Hour = { hour: string; tickets: PosOrderRow[]; sales: number | null; lines: number | null }
type Scope = { organizationId: bigint; companyId: bigint; sessionId: bigint; configId: bigint }

export function inPosScope(order: PosOrderRow, scope: Scope) {
  return (
    scope.configId > 0n &&
    parseStrictU64(order.organizationId ?? order.organization_id) === scope.organizationId &&
    parseStrictU64(order.companyId ?? order.company_id) === scope.companyId &&
    parseStrictU64(order.sessionId ?? order.session_id) === scope.sessionId &&
    parseStrictU64(order.configId ?? order.config_id) === scope.configId
  )
}

/** A matching row count alone cannot guarantee that the session and archive agree. */
export function posSessionCoverage(orders: readonly PosOrderRow[], ids: unknown, count: unknown) {
  if (!Array.isArray(ids) || parseStrictU64(count) !== BigInt(orders.length) || ids.length !== orders.length)
    return false
  const references = new Set(ids.map(parseStrictU64))
  if (references.size !== ids.length) return false
  return orders.every((order) => {
    const id = parseStrictU64(order.id)
    return id && references.delete(id)
  })
}

function ticketLineCount(lines: unknown) {
  if (!Array.isArray(lines) || !lines.length) return null
  const ids = lines.map(parseStrictU64)
  return ids.every(Boolean) && new Set(ids).size === lines.length ? lines.length : null
}

/** Use orders, never payment entries. The caller labels whether all pages are loaded. */
export function posHourlySales(orders: readonly PosOrderRow[], scope: Scope): Hour[] | null {
  if (!scope.organizationId || !scope.companyId || !scope.sessionId || !scope.configId) return null
  const hours = new Map<string, Hour>()
  const seen = new Set<bigint>()
  for (const order of orders) {
    if (!inPosScope(order, scope)) return null
    const state = variantTag(order.state).toLowerCase()
    if (["draft", "cancel", "cancelled"].includes(state)) continue
    if (!["paid", "done", "invoiced"].includes(state)) return null
    // The reducer also assigns Paid to partially paid tickets.
    const partial = order.isPartiallyPaid ?? order.is_partially_paid
    if (partial === true) continue
    if (partial !== false) return null
    const id = parseStrictU64(order.id)
    const date = posOrderDate(order.dateOrder ?? order.date_order)
    if (!id || seen.has(id) || !date) return null
    seen.add(id)
    const hour = date.toISOString().slice(0, 13)
    const bucket: Hour = hours.get(hour) ?? { hour, tickets: [], sales: 0, lines: 0 }
    const lines = ticketLineCount(order.lines)
    bucket.lines = lines != null && bucket.lines != null ? bucket.lines + lines : null
    const amount = order.amountTotal ?? order.amount_total
    // A masked total must not make a missing basket look free.
    const total =
      bucket.sales != null && typeof amount === "number" && amount >= 0 ? bucket.sales + amount : null
    bucket.sales = Number.isFinite(total) ? total : null
    bucket.tickets.push(order)
    hours.set(hour, bucket)
  }
  return [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour))
}
