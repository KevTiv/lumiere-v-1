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

/**
 * Estimates same-unit, untracked requirements before reservation.
 * One source quant must cover the cumulative demand for a product. A missing
 * quant, unit conversion or lot allocation cannot establish a zero shortage.
 */
export function materialStockPreview(
  order: Plan,
  { boms, lines, quants, products }: MaterialSources,
  organizationId: bigint,
  companyId: bigint,
): MaterialStockRow[] | null {
  const scoped = (row: Scoped) => id(row.organizationId) === organizationId && id(row.companyId) === companyId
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

  const availableBoms = boms.filter((row) => scoped(row) && id(row.id) === bomId)
  const bom = availableBoms[0]
  if (
    !bom ||
    availableBoms.length !== 1 ||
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
  for (const line of lines) {
    if (id(line.bomId) !== bomId) continue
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

  const components = new Map<bigint, Component>()
  for (const product of products) {
    const key = id(product.id)
    if (!key || !required.has(key) || id(product.organizationId) !== organizationId) continue
    if (components.has(key)) return null
    components.set(key, product)
  }
  const sources = new Map<bigint, Quant | null>()
  for (const quant of quants) {
    if (!scoped(quant)) continue
    const key = id(quant.productId)
    if (!key || !id(quant.locationId)) return null
    if (!required.has(key) || id(quant.locationId) !== source) continue
    const references = [quant.lotId, quant.ownerId, quant.packageId]
    if (references.some((ref) => id(ref))) continue
    // An ambiguous or masked identity cannot be used to calculate available stock.
    sources.set(key, sources.has(key) || !references.every(emptyOption) ? null : quant)
  }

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
    const quant = sources.get(productId)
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
