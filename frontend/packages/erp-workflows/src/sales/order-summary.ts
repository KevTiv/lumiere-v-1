/**
 * The order-to-cash summary shown on a sale order: Delivery / Invoice / Payment / Outstanding.
 *
 * Every value is derived from canonical records (order lines, linked invoices) at read time, never
 * from a local workflow flag, so it converges as soon as the underlying queries refresh.
 */

import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { normalizedTag, rowId } from "../core/row"
import { isPickingOpen } from "../inventory/fulfillment"
import { isSaleOrderConfirmed } from "./order-to-cash"

/**
 * `partial`: some delivered and a delivery is still open. `short`: some delivered and nothing is
 * left to deliver (the remainder was cancelled), so the shortfall will not arrive on its own.
 */
export type DeliverySummary = "none" | "pending" | "partial" | "short" | "complete"
export type InvoiceSummary = "none" | "draft" | "posted" | "credited"
export type PaymentSummary = "none" | "unpaid" | "partial" | "paid"

export interface OrderCashSummary {
  delivery: DeliverySummary
  invoice: InvoiceSummary
  payment: PaymentSummary
  /** Balance still due on posted customer invoices. */
  outstanding: number
}

/** Amounts are floats; anything under half a cent is settled. */
const EPSILON = 0.005

type Receivable = Omit<OrderCashSummary, "delivery">

const NO_RECEIVABLE: Receivable = { invoice: "none", payment: "none", outstanding: 0 }

function num(row: RowValueMap, ...keys: string[]): number {
  const value = Number(firstNonNullKey(row, ...keys) ?? 0)
  return Number.isFinite(value) ? value : 0
}

function summarizeDelivery(
  order: RowValueMap,
  lines: readonly RowValueMap[],
  pickings?: readonly RowValueMap[],
): DeliverySummary {
  if (!isSaleOrderConfirmed(order)) return "none"
  const stockLines = lines.filter((line) => !firstNonNullKey(line, "isService", "is_service"))
  const ordered = stockLines.reduce((sum, line) => sum + num(line, "productUomQty", "product_uom_qty"), 0)
  if (ordered <= 0) return "none"
  const delivered = stockLines.reduce((sum, line) => sum + num(line, "qtyDelivered", "qty_delivered"), 0)
  if (delivered + EPSILON >= ordered) return "complete"
  if (delivered <= EPSILON) return "pending"
  // Without the order's pickings the remainder's fate is unknown, so it stays "partial".
  const deliveryStillOpen = pickings?.some((p) => isPickingOpen(p) && !firstNonNullKey(p, "isReturn", "is_return"))
  return pickings && !deliveryStillOpen ? "short" : "partial"
}

function summarizeReceivable(moves: readonly RowValueMap[]): Receivable {
  let hasDraft = false
  const postedInvoices: RowValueMap[] = []
  const postedRefunds: RowValueMap[] = []
  for (const move of moves) {
    const type = normalizedTag(firstNonNullKey(move, "moveType", "move_type"))
    if (type !== "outinvoice" && type !== "outrefund") continue
    const state = accountMoveState.decode(move.state)
    if (state.kind !== "known") continue
    if (type === "outinvoice" && state.id === "Draft") hasDraft = true
    if (state.id === "Posted") {
      const posted = type === "outinvoice" ? postedInvoices : postedRefunds
      posted.push(move)
    }
  }
  if (postedInvoices.length === 0) {
    return hasDraft ? { invoice: "draft", payment: "none", outstanding: 0 } : NO_RECEIVABLE
  }

  const total = postedInvoices.reduce((sum, m) => sum + num(m, "amountTotal", "amount_total"), 0)
  const residual = Math.max(
    0,
    postedInvoices.reduce((sum, m) => sum + num(m, "amountResidual", "amount_residual"), 0),
  )
  const credited = postedRefunds.reduce((sum, m) => sum + num(m, "amountTotal", "amount_total"), 0)
  const payment: PaymentSummary =
    residual <= EPSILON ? "paid" : residual < total - EPSILON ? "partial" : "unpaid"
  return {
    invoice: total > EPSILON && credited + EPSILON >= total ? "credited" : "posted",
    payment,
    outstanding: residual,
  }
}

export function summarizeOrderToCash(
  order: RowValueMap,
  related: { lines: readonly RowValueMap[]; moves: readonly RowValueMap[]; pickings?: readonly RowValueMap[] },
): OrderCashSummary {
  return { delivery: summarizeDelivery(order, related.lines, related.pickings), ...summarizeReceivable(related.moves) }
}

function groupBy(rows: readonly RowValueMap[], ...keys: string[]): Map<string, RowValueMap[]> {
  const groups = new Map<string, RowValueMap[]>()
  for (const row of rows) {
    const key = firstNonNullKey(row, ...keys)
    if (key == null) continue
    const list = groups.get(String(key))
    if (list) list.push(row)
    else groups.set(String(key), [row])
  }
  return groups
}

/** Order rows extended with the summary as flat, table-friendly columns. */
export function withOrderCashSummary<T extends RowValueMap>(
  orders: readonly T[],
  lines: readonly RowValueMap[],
  moves: readonly RowValueMap[],
  pickings?: readonly RowValueMap[],
): Array<T & { deliverySummary: DeliverySummary; invoiceSummary: InvoiceSummary; paymentSummary: PaymentSummary; outstandingAmount: number }> {
  const linesByOrder = groupBy(lines, "orderId", "order_id")
  const movesByOrder = groupBy(moves, "saleOrderId", "sale_order_id")
  const pickingsByOrder = pickings ? groupBy(pickings, "saleId", "sale_id") : undefined
  return orders.map((order) => {
    const id = rowId(order)
    const summary = summarizeOrderToCash(order, {
      lines: linesByOrder.get(id) ?? [],
      moves: movesByOrder.get(id) ?? [],
      pickings: pickingsByOrder ? (pickingsByOrder.get(id) ?? []) : undefined,
    })
    return {
      ...order,
      deliverySummary: summary.delivery,
      invoiceSummary: summary.invoice,
      paymentSummary: summary.payment,
      outstandingAmount: summary.outstanding,
    }
  })
}

/** Derive only the fields backed by reads that completed in the current scope. */
export function withAvailableOrderCashSummary<T extends RowValueMap>(
  orders: readonly T[],
  related: {
    lines?: readonly RowValueMap[]
    moves?: readonly RowValueMap[]
    pickings?: readonly RowValueMap[]
  },
) {
  const { lines, moves, pickings } = related
  return withOrderCashSummary(orders, lines ?? [], moves ?? [], pickings).map((row) => ({
    ...row,
    deliverySummary: lines === undefined || pickings === undefined ? "unavailable" as const : row.deliverySummary,
    invoiceSummary: moves === undefined ? "unavailable" as const : row.invoiceSummary,
    paymentSummary: moves === undefined ? "unavailable" as const : row.paymentSummary,
    outstandingAmount: moves === undefined ? null : row.outstandingAmount,
  }))
}
