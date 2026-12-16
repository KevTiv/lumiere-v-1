import { productionPlanningState } from "./manufacturing-order"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

// A projection may omit fields under the actor's field mask. Validate every
// numeric or identity field at the read boundary before computing a shortage.
type Projection<Columns extends string> = { readonly [Column in Columns]?: unknown }
type Scoped = Projection<"id" | "organizationId" | "companyId">
type Material = Scoped & Projection<"productId" | "productQty" | "productUomId">
type Plan = Material & Projection<"bomId" | "locationSrcId" | "moveRawIds" | "moveRawCount" | "reservationState">
type Component = Projection<"id" | "organizationId" | "name" | "active" | "tracking" | "uomId">
type Quant = Scoped &
  Projection<
    | "productId"
    | "locationId"
    | "productVariantId"
    | "lotId"
    | "ownerId"
    | "packageId"
    | "quantity"
    | "availableQuantity"
    | "isOutdated"
  >
type MaterialSources = {
  boms: readonly (Material & Projection<"bomLineIds">)[]
  lines: readonly (Material & Projection<"bomId">)[]
  quants: readonly Quant[]
  products: readonly Component[]
}

export type MaterialStockRow = {
  productId: string
  product: string
  uomId: string
  required: number
  stock: { id: string; available: number; shortage: number } | null
}

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0

const id = (value: unknown) => parseStrictU64(value) || undefined

function emptyOption(value: unknown) {
  return (
    value === null ||
    (typeof value === "object" && value !== null && Object.keys(value).length === 1 && "none" in value)
  )
}

/** Index shared stock once so comparing orders does not scan every source per order. */
function materialIndex(
  { boms, lines, quants, products }: MaterialSources,
  organizationId: bigint,
  companyId: bigint,
) {
  const scoped = (row: Scoped) => id(row.organizationId) === organizationId && id(row.companyId) === companyId
  const byBom = new Map<bigint, MaterialSources["boms"][number] | null>()
  for (const bom of boms) {
    const key = id(bom.id)
    if (key && scoped(bom)) byBom.set(key, byBom.has(key) ? null : bom)
  }
  const linesByBom = new Map<bigint, MaterialSources["lines"][number][]>()
  for (const line of lines) {
    const key = id(line.bomId)
    if (!key) continue
    const group = linesByBom.get(key) ?? []
    group.push(line)
    linesByBom.set(key, group)
  }
  const components = new Map<bigint, Component | null>()
  for (const product of products) {
    const key = id(product.id)
    if (key && id(product.organizationId) === organizationId)
      components.set(key, components.has(key) ? null : product)
  }
  const sources = new Map<string, Quant | null>()
  for (const quant of quants) {
    if (!scoped(quant)) continue
    const productId = id(quant.productId)
    const source = id(quant.locationId)
    if (!productId || !source) return null
    const references = [quant.lotId, quant.ownerId, quant.packageId]
    if (references.some((ref) => id(ref))) continue
    const key = `${source}:${productId}`
    // An ambiguous or masked identity cannot be used to calculate available stock.
    sources.set(
      key,
      sources.has(key) || !emptyOption(quant.productVariantId) || !references.every(emptyOption)
        ? null
        : quant,
    )
  }
  return { scoped, byBom, linesByBom, components, sources }
}

export function materialStockPreview(
  order: Plan,
  sources: MaterialSources,
  organizationId: bigint,
  companyId: bigint,
) {
  const index = materialIndex(sources, organizationId, companyId)
  return index && preview(order, index)
}

/**
 * Estimates same-unit, untracked requirements before reservation.
 * One source quant must cover the cumulative demand for a product. A missing
 * quant, unit conversion or lot allocation cannot establish a zero shortage.
 */
function preview(
  order: Plan,
  { scoped, byBom, linesByBom, components, sources }: NonNullable<ReturnType<typeof materialIndex>>,
): MaterialStockRow[] | null {
  const bomId = id(order.bomId)
  const source = id(order.locationSrcId)
  if (
    order.reservationState === "reserved" ||
    !scoped(order) ||
    !id(order.id) ||
    !bomId ||
    !source ||
    !id(order.productId) ||
    !id(order.productUomId) ||
    !positive(order.productQty) ||
    !Array.isArray(order.moveRawIds) ||
    order.moveRawIds.length ||
    parseStrictU64(order.moveRawCount) !== 0n
  )
    return null

  const bom = byBom.get(bomId)
  if (
    !bom ||
    id(bom.productId) !== id(order.productId) ||
    id(bom.productUomId) !== id(order.productUomId) ||
    !positive(bom.productQty) ||
    !Array.isArray(bom.bomLineIds) ||
    !bom.bomLineIds.length
  )
    return null

  const pending = new Set(bom.bomLineIds.map(id))
  if (pending.has(undefined) || pending.size !== bom.bomLineIds.length) return null
  const scale = order.productQty / bom.productQty
  const required = new Map<bigint, { quantity: number; uomId: bigint }>()
  for (const line of linesByBom.get(bomId) ?? []) {
    const productId = id(line.productId)
    const uomId = id(line.productUomId)
    if (!scoped(line) || !pending.delete(id(line.id)) || !productId || !uomId || !positive(line.productQty))
      return null
    const previous = required.get(productId)
    if (previous && previous.uomId !== uomId) return null
    const quantity = (previous?.quantity ?? 0) + line.productQty * scale
    if (!positive(quantity)) return null
    required.set(productId, { quantity, uomId })
  }
  if (pending.size) return null

  const rows: MaterialStockRow[] = []
  for (const [productId, demand] of required) {
    const product = components.get(productId)
    if (
      !product ||
      product.active !== true ||
      product.tracking !== "none" ||
      id(product.uomId) !== demand.uomId
    )
      return null
    const quant = sources.get(`${source}:${productId}`)
    const quantId = id(quant?.id)
    const available =
      quant &&
      quantId &&
      quant.isOutdated === false &&
      typeof quant.quantity === "number" &&
      Number.isFinite(quant.quantity) &&
      quant.quantity >= 0 &&
      typeof quant.availableQuantity === "number" &&
      Number.isFinite(quant.availableQuantity) &&
      quant.availableQuantity >= 0 &&
      quant.availableQuantity <= quant.quantity
        ? quant.availableQuantity
        : null
    rows.push({
      productId: String(productId),
      product: typeof product.name === "string" && product.name.trim() ? product.name : `#${productId}`,
      uomId: String(demand.uomId),
      required: demand.quantity,
      stock:
        available !== null && quantId
          ? { id: String(quantId), available, shortage: Math.max(0, demand.quantity - available) }
          : null,
    })
  }
  return rows
}

type OrderDemand = Plan & Projection<"state">
type Demand = MaterialStockRow & { locationId: string; orderIds: string[] }

/** Compare all outstanding orders against a single stock balance per source and component. */
export function productionDemand(
  orders: readonly OrderDemand[],
  sources: MaterialSources,
  organizationId: bigint,
  companyId: bigint,
) {
  const index = materialIndex(sources, organizationId, companyId)
  if (!index || !organizationId || !companyId) return null
  const totals = new Map<string, Demand>()
  const seen = new Set<string>()
  const unverified: string[] = []
  for (const order of orders) {
    if (!id(order.organizationId) || !id(order.companyId)) return null
    if (!index.scoped(order)) continue
    const state = productionPlanningState(order.state)
    if (state === "excluded") continue
    const orderId = id(order.id)?.toString()
    if (!orderId || seen.has(orderId)) return null
    seen.add(orderId)
    if (state === "unknown") {
      unverified.push(orderId)
      continue
    }
    // A previous material movement precludes using the full bill as remaining demand.
    if (
      Array.isArray(order.moveRawIds) &&
      order.moveRawIds.length &&
      parseStrictU64(order.moveRawCount) === BigInt(order.moveRawIds.length)
    )
      continue
    const rows = preview(order, index)
    const locationId = id(order.locationSrcId)?.toString()
    if (!rows || !locationId) {
      unverified.push(orderId)
      continue
    }
    for (const row of rows) {
      const key = `${locationId}:${row.productId}:${row.uomId}`
      const total: Demand = totals.get(key) ?? { ...row, locationId, required: 0, orderIds: [] }
      total.required += row.required
      if (!Number.isFinite(total.required)) return null
      total.orderIds.push(orderId)
      if (total.stock) total.stock.shortage = Math.max(0, total.required - total.stock.available)
      totals.set(key, total)
    }
  }
  const priority = (row: Demand) => (!row.stock ? 1 : row.stock.shortage > 0 ? 0 : 2)
  return { rows: [...totals.values()].sort((a, b) => priority(a) - priority(b)), unverified }
}
