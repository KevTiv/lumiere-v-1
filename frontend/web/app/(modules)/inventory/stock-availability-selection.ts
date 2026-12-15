import type { QueryRow } from "@lumiere/api-client"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { isPlanningLocation } from "@lumiere/erp-shared/stock-availability"
import type { AvailabilityScope } from "./use-availability-source"

export interface StockFocus {
  kind: "product" | "stock"
  id: unknown
}

function key(value: unknown) {
  const id = parseStrictU64(value)
  return id ? id.toString() : ""
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

/** Match the floor renderer's zone roots and immediate child locations. Never guess a warehouse. */
export function floorPlanTarget(
  location: unknown,
  locations: readonly QueryRow[],
  activeWarehouses: readonly QueryRow[],
  zones: readonly QueryRow[],
  scope: AvailabilityScope,
) {
  const locationId = key(location)
  if (!locationId) return null
  const belongs = (row: QueryRow) =>
    parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId
  const inCompany = (row: QueryRow) => parseStrictU64(getRowField(row, "companyId")) === scope.companyId
  const available = locations.filter(
    (row) =>
      belongs(row) && (getRowField(row, "companyId") === null || inCompany(row)) && row.active === true,
  )
  const matches = available.filter((row) => key(row.id) === locationId)
  if (matches.length !== 1) return null
  const parent = key(getRowField(matches[0]!, "locationId"))
  const roots = new Set([locationId])
  if (parent && available.some((row) => key(row.id) === parent)) roots.add(parent)
  const warehouseIds = new Set(
    activeWarehouses
      .filter((row) => belongs(row) && inCompany(row) && row.active === true)
      .map((row) => key(row.id)),
  )
  const candidates = zones.filter(
    (zone) =>
      belongs(zone) &&
      getRowField(zone, "isActive") === true &&
      key(zone.id) &&
      roots.has(key(getRowField(zone, "locationId"))) &&
      warehouseIds.has(key(getRowField(zone, "warehouseId"))),
  )
  if (candidates.length !== 1) return null
  const warehouseId = key(getRowField(candidates[0]!, "warehouseId"))
  return warehouseId ? { warehouseId, locationId } : null
}

/** A record sheet supplies only a reference. Resolve its current dimensions from the scoped read. */
export function resolveStockFocus(focus: StockFocus, quants: readonly QueryRow[], scope: AvailabilityScope) {
  const id = key(focus.id)
  if (!id) return null
  if (focus.kind === "product") return { productId: id }
  const matches = quants.filter(
    (row) =>
      key(row.id) === id &&
      parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId &&
      parseStrictU64(getRowField(row, "companyId")) === scope.companyId,
  )
  if (matches.length !== 1) return null
  const row = matches[0]!
  const productId = key(getRowField(row, "productId"))
  const locationId = key(getRowField(row, "locationId"))
  const variant = getRowField(row, "productVariantId")
  const variantId = key(variant) || undefined
  if (getRowField(row, "ownerId") !== null || (variant !== null && !variantId)) return null
  return productId && locationId ? { productId, locationId, variantId } : null
}

export function catalogueLabels(
  rows: readonly QueryRow[],
  { organizationId }: AvailabilityScope,
  kind: "product" | "unit",
) {
  const labels = new Map<string, string>()
  for (const row of rows) {
    const id = key(row.id)
    if (!id || parseStrictU64(getRowField(row, "organizationId")) !== organizationId) continue
    const name = text(row.name)
    const label =
      kind === "product"
        ? [name || "#" + id, text(getRowField(row, "defaultCode"))].filter(Boolean).join(" · ")
        : text(row.symbol) || name
    if (label) labels.set(id, label)
  }
  return labels
}

export function planningProducts(
  products: readonly QueryRow[],
  units: readonly QueryRow[],
  scope: AvailabilityScope,
) {
  const unitLabels = catalogueLabels(
    units.filter((row) => getRowField(row, "isActive") === true),
    scope,
    "unit",
  )
  const labels = catalogueLabels(products, scope, "product")
  return products.flatMap((row) => {
    const value = key(row.id)
    const kind = text(row.type ?? row.type_)
    const tracking = text(row.tracking)
    const uomId = key(getRowField(row, "uomId"))
    const unit = unitLabels.get(uomId)
    const label = labels.get(value)
    if (
      !label ||
      parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
      row.active !== true ||
      !kind ||
      kind === "service" ||
      !unit ||
      (tracking !== "none" && tracking !== "lot")
    )
      return []
    return [{ value, label, tracking, uomId, unit }]
  })
}

export function planningLocations(
  locations: readonly QueryRow[],
  warehouses: readonly QueryRow[],
  scope: AvailabilityScope,
) {
  return locations.flatMap((row) => {
    const value = key(row.id)
    if (!value || !isPlanningLocation(row, warehouses, scope)) return []
    return [{ value, label: text(getRowField(row, "completeName")) || text(row.name) || "#" + value }]
  })
}

/** Variant IDs must be selected explicitly, never rolled into the template quantity. */
export function planningVariants(
  productId: string,
  quants: readonly QueryRow[],
  moves: readonly QueryRow[],
  scope: AvailabilityScope,
) {
  if (!key(productId)) return []
  const values = new Set<string>()
  for (const rows of [quants, moves]) {
    for (const row of rows) {
      if (
        key(getRowField(row, "productId")) !== productId ||
        parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
        parseStrictU64(getRowField(row, "companyId")) !== scope.companyId ||
        getRowField(row, "ownerId") !== null
      )
        continue
      const variantId = getRowField(row, "productVariantId")
      if (variantId === null) values.add("base")
      else if (key(variantId)) values.add(key(variantId))
    }
  }
  return [...values].sort()
}
