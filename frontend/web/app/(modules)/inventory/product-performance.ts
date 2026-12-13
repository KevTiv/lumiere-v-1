import type { QueryRow } from "@lumiere/api-client"
import { isHistoryTimestampInRange, type HistoryBounds } from "@lumiere/erp-shared/history-period"
import { inventoryQuantity, scopedStockRows } from "@lumiere/erp-shared/replenishment-stock"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { normalizedTag } from "@lumiere/erp-workflows"
import { moduleHistoryTimestampMs } from "@lumiere/ui/lib/module-history-filter"
import type { AvailabilityScope } from "./use-availability-source"

interface SaleMeasure {
  currencyId: string
  uomId: string
  variantId: string | null
  quantity: number
  subtotal: number
}

interface DatedSale extends SaleMeasure {
  id: string
  orderId: string
  reference: string
  date: string
}

function key(row: QueryRow, field: string) {
  const id = parseStrictU64(getRowField(row, field))
  return id ? id.toString() : ""
}

/**
 * Measure confirmed order volume using the line's discounted, untaxed
 * amount. The catalogue cost has no dated cost currency, so it cannot establish margin.
 */
export function productPerformance(
  scope: AvailabilityScope,
  productId: string,
  orders: readonly QueryRow[],
  lines: readonly QueryRow[],
  bounds: HistoryBounds,
) {
  const byOrder = new Map<string, QueryRow | null>()
  for (const row of scopedStockRows(orders, scope)) {
    const id = key(row, "id")
    if (id) byOrder.set(id, byOrder.has(id) ? null : row)
  }
  const dated: DatedSale[] = []
  const grouped = new Map<string, SaleMeasure>()
  const seen = new Set<string>()
  let partial = false
  for (const line of scopedStockRows(lines, scope)) {
    const candidate = key(line, "productId")
    if (candidate && candidate !== productId) continue
    const orderId = key(line, "orderId")
    const order = byOrder.get(orderId)
    if (!order) {
      partial = true
      continue
    }
    const state = normalizedTag(order.state)
    if (["draft", "sent", "toapprove", "cancel", "cancelled"].includes(state)) continue
    const timestamp = moduleHistoryTimestampMs(getRowField(order, "dateOrder"), "UTC", "microseconds")
    if (timestamp === null || (state !== "sale" && state !== "done")) {
      partial = true
      continue
    }
    if (!isHistoryTimestampInRange(timestamp, bounds)) continue
    const display = getRowField(line, "displayType")
    const advance = getRowField(line, "isDownpayment")
    const expense = getRowField(line, "isExpense")
    if (display != null || advance === true || expense === true) continue
    const id = key(line, "id")
    const currencyId = key(line, "currencyId")
    const uomId = key(line, "productUom")
    const variantId = getRowField(line, "productVariantId") === null ? null : key(line, "productVariantId")
    const quantity = inventoryQuantity(getRowField(line, "productUomQty"))
    const subtotal = inventoryQuantity(getRowField(line, "priceSubtotal"))
    if (
      !candidate ||
      !id ||
      seen.has(id) ||
      display !== null ||
      advance !== false ||
      expense !== false ||
      !currencyId ||
      currencyId !== key(order, "currencyId") ||
      !uomId ||
      variantId === "" ||
      !quantity ||
      quantity <= 0 ||
      subtotal == null ||
      subtotal < 0 ||
      !Number.isFinite(subtotal / quantity)
    ) {
      partial = true
      continue
    }
    seen.add(id)
    const dimensions = { currencyId, uomId, variantId }
    const group = [currencyId, uomId, variantId].join("/")
    const total = grouped.get(group) ?? { ...dimensions, quantity: 0, subtotal: 0 }
    total.quantity += quantity
    total.subtotal += subtotal
    if (!Number.isFinite(total.quantity) || !Number.isFinite(total.subtotal)) partial = true
    grouped.set(group, total)
    dated.push({
      ...dimensions,
      quantity,
      subtotal,
      id,
      orderId,
      reference: typeof order.name === "string" && order.name.trim() ? order.name : "#" + orderId,
      date: new Date(timestamp).toISOString().slice(0, 10),
    })
  }
  dated.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
  return { dated, totals: partial ? [] : [...grouped.values()], partial }
}
