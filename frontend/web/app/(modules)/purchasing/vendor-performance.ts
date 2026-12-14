import { inventoryQuantity } from "@lumiere/erp-shared/replenishment-stock"
import { stbTimestampToExactIso } from "@lumiere/erp-shared/stb-timestamp"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { purchaseOrderLineState } from "@lumiere/erp-shared/state-registry"
import { isPurchaseOrderConfirmed } from "@lumiere/erp-workflows"

type Fields<K extends string> = { readonly [P in K]?: unknown }
type ScopedRow = Fields<"id" | "organizationId" | "companyId">
type Order = ScopedRow & Fields<"partnerId" | "state" | "currencyId" | "dateOrder" | "name">
type Item = ScopedRow & Fields<"productId" | "productVariantId" | "productUom" | "state">
type Line = Item &
  Fields<
    | "orderId"
    | "displayType"
    | "partnerId"
    | "currencyId"
    | "productQty"
    | "qtyReceived"
    | "priceUnit"
    | "datePlanned"
  >
type Move = Item & Fields<"purchaseLineId" | "pickingId" | "isDone" | "scrapped" | "quantityDone">
type Receipt = ScopedRow & Fields<"purchaseId" | "pickingCode" | "isReturn" | "state" | "dateDone" | "name">
type Scope = { organizationId: bigint; companyId: bigint }
type PurchaseSources = Scope & {
  orders: readonly Order[]
  lines: readonly Line[]
  receipts?: { moves: readonly Move[]; pickings: readonly Receipt[] }
}
export interface PurchaseItem {
  productId: string
  variantId: string | null
  unitId: string
}
export interface SourceLine extends PurchaseItem {
  orderId: string
  orderName: string
  lineId: string
}
interface Delivery extends SourceLine {
  planned: string
  received: string
  onTime: boolean
  receipts: { id: string; name: string; day: string }[]
}
interface PriceDay {
  day: string
  price: number
  sources: SourceLine[]
}
interface PriceChange extends PurchaseItem {
  currencyId: string
  previous: PriceDay
  current: PriceDay
  difference: number
}
export interface VendorPerformance {
  vendorId: string
  lineCount: number
  deliveries: Delivery[]
  changes: PriceChange[]
}

const id = (value: unknown) => (parseStrictU64(value) || undefined)?.toString()
const day = (value: unknown) => {
  if (
    typeof value === "string" &&
    stbTimestampToExactIso(value.slice(0, 10))?.slice(0, 10) !== value.slice(0, 10)
  )
    return
  return stbTimestampToExactIso(value)?.slice(0, 10)
}

// Duplicate keys are ambiguous. A second occurrence must never replace earlier evidence.
function index<T extends ScopedRow>(rows: readonly T[], scope: Scope) {
  const result = new Map<string, T | null>()
  for (const row of rows) {
    if (
      parseStrictU64(row.organizationId) !== scope.organizationId ||
      parseStrictU64(row.companyId) !== scope.companyId
    )
      continue
    const key = id(row.id)
    if (key) result.set(key, result.has(key) ? null : row)
  }
  return result
}

function receiptEvidence(input: PurchaseSources) {
  if (!input.receipts) return
  const pickings = index(input.receipts.pickings, input)
  const byLine = new Map<string, Move[]>()
  for (const move of index(input.receipts.moves, input).values()) {
    if (!move || move.state === "cancel") continue
    const key = id(move.purchaseLineId)
    if (!key) continue
    const group = byLine.get(key) ?? []
    group.push(move)
    byLine.set(key, group)
  }

  return (source: SourceLine, line: Line, quantity: number): Delivery | undefined => {
    const planned = day(line.datePlanned)
    const received = inventoryQuantity(line.qtyReceived)
    if (!planned || !received || Math.abs(received - quantity) > 1e-9) return
    const receipts = new Map<string, Delivery["receipts"][number]>()
    let total = 0
    for (const move of byLine.get(source.lineId) ?? []) {
      const pickingId = id(move.pickingId)
      const picking = pickingId && pickings.get(pickingId)
      const amount = inventoryQuantity(move.quantityDone)
      if (
        !pickingId ||
        !picking ||
        picking.state !== "done" ||
        picking.pickingCode !== "incoming" ||
        picking.isReturn !== false ||
        id(picking.purchaseId) !== source.orderId ||
        move.isDone !== true ||
        move.state !== "done" ||
        move.scrapped !== false ||
        id(move.productId) !== source.productId ||
        id(move.productUom) !== source.unitId ||
        (move.productVariantId === null ? null : id(move.productVariantId)) !== source.variantId ||
        amount === undefined ||
        amount < 0
      )
        return
      if (amount === 0) continue
      const completed = day(picking.dateDone)
      if (!completed) return
      receipts.set(pickingId, { id: pickingId, name: String(picking.name || pickingId), day: completed })
      total += amount
    }
    // A partial receipt and its backorder count once, on the day the full line arrived.
    if (!receipts.size || Math.abs(total - received) > 1e-9) return
    const evidence = [...receipts.values()].sort((a, b) => a.day.localeCompare(b.day))
    const last = evidence[evidence.length - 1].day
    return { ...source, planned, received: last, onTime: last <= planned, receipts: evidence }
  }
}

interface PriceSample {
  source: SourceLine
  currencyId: string
  day: string
  quantity: number
  unitPrice: number
}

function priceChanges(samples: PriceSample[]) {
  const groups = new Map<string, Map<string, PriceSample[]>>()
  for (const sample of samples) {
    const { productId, variantId, unitId } = sample.source
    const key = [productId, variantId, unitId, sample.currencyId].join("/")
    const days = groups.get(key) ?? new Map<string, PriceSample[]>()
    const rows = days.get(sample.day) ?? []
    rows.push(sample)
    days.set(sample.day, rows)
    groups.set(key, days)
  }
  const changes: PriceChange[] = []
  for (const days of groups.values()) {
    if (days.size < 2) continue
    // Compare the two latest distinct order dates. Quantity weighting avoids a row-order tie break.
    const [current, previous] = [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-2)
      .reverse()
      .map(([day, rows]) => {
        const total = rows.reduce((sum, row) => sum + row.unitPrice * row.quantity, 0)
        const quantity = rows.reduce((sum, row) => sum + row.quantity, 0)
        return {
          day,
          price: Number.isFinite(quantity) ? total / quantity : NaN,
          sources: rows.map((row) => row.source),
          currencyId: rows[0].currencyId,
        }
      })
    const { productId, variantId, unitId } = current.sources[0]
    const { currencyId } = current
    const difference = current.price - previous.price
    if (Number.isFinite(difference))
      changes.push({ productId, variantId, unitId, currencyId, current, previous, difference })
  }
  return changes.sort((a, b) => b.current.day.localeCompare(a.current.day))
}

/** Pass complete, authorised collections. Missing stock access does not suppress confirmed PO prices. */
export function vendorPerformance(input: PurchaseSources): VendorPerformance[] {
  if (input.organizationId <= 0n || input.companyId <= 0n) return []
  const orders = index(input.orders, input)
  const deliveryFor = receiptEvidence(input)
  type Evidence = { lineCount: number; deliveries: Delivery[]; samples: PriceSample[] }
  const vendors = new Map<string, Evidence>()
  for (const [lineId, line] of index(input.lines, input)) {
    if (!line || line.displayType !== null) continue
    const state = purchaseOrderLineState.id(line.state)
    if (state !== "Draft" && state !== "Confirmed" && state !== "Done") continue
    const orderId = id(line.orderId)
    const order = orderId && orders.get(orderId)
    if (!orderId || !order || !isPurchaseOrderConfirmed(order)) continue
    const vendorId = id(order.partnerId)
    const productId = id(line.productId)
    const variantId = line.productVariantId === null ? null : id(line.productVariantId)
    const unitId = id(line.productUom)
    const quantity = inventoryQuantity(line.productQty)
    if (
      !vendorId ||
      vendorId !== id(line.partnerId) ||
      !productId ||
      variantId === undefined ||
      !unitId ||
      !quantity ||
      quantity <= 0
    )
      continue
    const vendor: Evidence = vendors.get(vendorId) ?? { lineCount: 0, deliveries: [], samples: [] }
    const source = { orderId, orderName: String(order.name || orderId), lineId, productId, variantId, unitId }
    vendor.lineCount++
    const delivery = deliveryFor?.(source, line, quantity)
    if (delivery) vendor.deliveries.push(delivery)
    const ordered = day(order.dateOrder)
    const currencyId = id(line.currencyId)
    const unitPrice = inventoryQuantity(line.priceUnit)
    if (
      ordered &&
      currencyId &&
      currencyId === id(order.currencyId) &&
      unitPrice !== undefined &&
      unitPrice >= 0
    )
      vendor.samples.push({ source, day: ordered, currencyId, quantity, unitPrice })
    vendors.set(vendorId, vendor)
  }
  return [...vendors].map(([vendorId, { lineCount, deliveries, samples }]) => ({
    vendorId,
    lineCount,
    changes: priceChanges(samples),
    deliveries: deliveries.sort((a, b) => b.received.localeCompare(a.received)),
  }))
}
