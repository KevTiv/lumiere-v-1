import { accountMoveDetailHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import {
  timestampMicros,
  type OrderToCashProjection,
  type OrderToCashRow,
  type OrderToCashScope,
} from "@lumiere/query-hooks/hooks/order-to-cash"

type Assigned = OrderToCashProjection & { userId?: unknown; user_id?: unknown }
type Order = Assigned & { confirmationDate?: unknown; confirmation_date?: unknown }
type Delivery = Assigned & {
  scheduledDate?: unknown
  scheduled_date?: unknown
  dateDone?: unknown
  date_done?: unknown
}
type Invoice = OrderToCashProjection & { invoiceUserId?: unknown; invoice_user_id?: unknown }

function dateMs(raw: unknown) {
  const micros = timestampMicros(raw)
  if (micros == null || micros <= 0n) return null
  const ms = Number(micros / 1000n)
  return Number.isFinite(new Date(ms).getTime()) ? ms : null
}

/** Use the exact pending handoff. A completed part of a split delivery never owns the next step. */
export function distributorFollowup(
  row: OrderToCashRow,
  scope: OrderToCashScope,
  orders: readonly Order[],
  pickings: readonly Delivery[],
  invoices: readonly Invoice[],
) {
  const scoped = (record: OrderToCashProjection) =>
    parseStrictU64(record.organizationId ?? record.organization_id) === scope.organizationId &&
    parseStrictU64(record.companyId ?? record.company_id) === scope.companyId
  const matches = orders.filter(
    (candidate) => scoped(candidate) && parseStrictU64(candidate.id) === row.orderId,
  )
  const [order] = matches
  if (!order || matches.length !== 1) return null
  const base = {
    kind: "confirmed" as const,
    date: dateMs(order.confirmationDate ?? order.confirmation_date),
    owner: order.userId ?? order.user_id,
    href: null,
  }
  if (row.stage === "to_collect") {
    const [outstanding] = row.handoffs.invoices
      .flatMap((invoice) => {
        const date = dateMs(invoice.dueMicros)
        return invoice.state === "posted" && invoice.residual > 0.0001 && date != null
          ? [{ id: invoice.id, date }]
          : []
      })
      .sort((a, b) => a.date - b.date)
    if (!outstanding) return base
    const sources = invoices.filter(
      (invoice) =>
        scoped(invoice) &&
        parseStrictU64(invoice.saleOrderId ?? invoice.sale_order_id) === row.orderId &&
        parseStrictU64(invoice.id) === outstanding.id,
    )
    const [source] = sources
    if (!source || sources.length !== 1) return base
    return {
      kind: "invoice" as const,
      date: outstanding.date,
      owner: source.invoiceUserId ?? source.invoice_user_id,
      href: accountMoveDetailHref(outstanding.id),
    }
  }
  if (row.stage !== "to_deliver" && row.stage !== "to_invoice") return base
  const unfinished = row.stage === "to_deliver"
  const needed = row.handoffs.pickings.filter((picking) => (picking.state !== "done") === unfinished)
  const ids = new Set(needed.map((picking) => picking.id))
  const deliveries = pickings.flatMap((item) => {
    const id = parseStrictU64(item.id)
    if (!id || !ids.has(id) || !scoped(item) || parseStrictU64(item.saleId ?? item.sale_id) !== row.orderId)
      return []
    const date = dateMs(
      unfinished ? (item.scheduledDate ?? item.scheduled_date) : (item.dateDone ?? item.date_done),
    )
    return [{ id, date, item }]
  })
  if (
    !needed.length ||
    deliveries.length !== needed.length ||
    new Set(deliveries.map((p) => p.id)).size !== needed.length
  )
    return base
  if (deliveries.some(({ date }) => date == null) && (!unfinished || deliveries.length > 1)) return base
  const [first] = deliveries.sort((a, b) => {
    if (a.date == null || b.date == null) return 0
    return unfinished ? a.date - b.date : b.date - a.date
  })
  if (!first) return base
  return {
    kind: unfinished ? ("scheduled" as const) : ("delivered" as const),
    date: first.date,
    owner: unfinished ? (first.item.userId ?? first.item.user_id) : base.owner,
    href: stockTransferRecordPageHref(first.id),
  }
}

export function distributorElapsedDays(date: number, now: number) {
  const day = 86_400_000
  return Math.floor(date / day) - Math.floor(now / day)
}
