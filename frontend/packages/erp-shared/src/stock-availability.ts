import { inventoryQuantity } from "./replenishment-stock"
import { stbTimestampToExactIso } from "./stb-timestamp"
import { parseStrictU64 } from "./u64"

// Actor-masked HTTP projections have camelCase keys and explicit null options.
// An absent key is unknown and cannot prove that a restriction is absent.
type Fields<K extends string> = { readonly [P in K]?: unknown }
type Scoped = Fields<"id" | "organizationId" | "companyId">
type Item = Scoped & Fields<"productId" | "productVariantId" | "ownerId">
type Quant = Item &
  Fields<"locationId" | "lotId" | "quantity" | "reservedQuantity" | "availableQuantity" | "isOutdated">
type Lot = Item & Fields<"expirationDate" | "removalDate" | "isLocked" | "isScrap">
type Picking = Scoped &
  Fields<"state" | "pickingCode" | "scheduledDate" | "locationId" | "locationDestId" | "saleId">
type Move = Item &
  Fields<
    | "locationId"
    | "locationDestId"
    | "lotId"
    | "pickingId"
    | "isDone"
    | "state"
    | "isBlocked"
    | "scrapped"
    | "dateExpected"
    | "productUom"
    | "productUomQty"
    | "quantityDone"
    | "purchaseLineId"
  >
type Scope = { organizationId: bigint; companyId: bigint }

export interface StockAvailabilityInput extends Scope {
  productId: string
  locationId: string
  uomId: string
  variantId?: string
  tracking: string
  today: string
  dueDate: string
  /** Additional uncommitted demand, in the product's stock unit. */
  quantity: number
  quants: readonly Quant[]
  moves: readonly Move[]
  lots?: readonly Lot[]
  pickings?: readonly Picking[]
}

export interface StockMovement {
  id: string
  pickingId: string | null
  date: string
  quantity: number
  direction: "in" | "out"
  late: boolean
  overdue: boolean
  reserved: boolean
}

export interface StockAvailability {
  onHand: number
  reserved: number
  available: number
  /** Existing free stock that remains eligible through the requested day. */
  eligibleThroughDueDate: number
  /** Balance before applying the new request. Can be negative for existing deficits. */
  projected: number
  shortage: number
  firstShortageDate: string | null
  movements: StockMovement[]
  quantIds: string[]
}

const epsilon = 1e-9
const id = (v: unknown) => (parseStrictU64(v) || undefined)?.toString()
const optionalId = (v: unknown) => (v === null ? null : id(v))
const validDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && stbTimestampToExactIso(v)?.slice(0, 10) === v
const day = (v: unknown) => {
  if (typeof v === "string" && !validDay(v.slice(0, 10))) return undefined
  return stbTimestampToExactIso(v)?.slice(0, 10)
}
const inScope = (row: Scoped, scope: Scope) =>
  parseStrictU64(row.organizationId) === scope.organizationId &&
  parseStrictU64(row.companyId) === scope.companyId

/** Mirror location_blocks_atp, including warehouses that use a regular internal location for QC. */
export function isPlanningLocation(
  location: Scoped & Fields<"active" | "usage" | "scrapLocation">,
  warehouses: readonly (Scoped & Fields<"whQcStockLocId">)[],
  scope: Scope,
): boolean {
  const key = id(location.id)
  if (
    !key ||
    !inScope(location, scope) ||
    scope.companyId <= 0n ||
    scope.organizationId <= 0n ||
    location.active !== true ||
    location.scrapLocation !== false ||
    location.usage !== "internal"
  )
    return false
  return warehouses.every((warehouse) => {
    if (!inScope(warehouse, scope)) return false
    const quarantine = optionalId(warehouse.whQcStockLocId)
    return quarantine !== undefined && quarantine !== key
  })
}

function scopedIndex<T extends Scoped>(rows: readonly T[], scope: Scope) {
  const result = new Map<string, T | null>()
  for (const row of rows) {
    if (!inScope(row, scope)) continue
    const key = id(row.id)
    if (key) result.set(key, result.has(key) ? null : row)
  }
  return result
}

function lotEligibility(input: StockAvailabilityInput) {
  const byId = scopedIndex(input.lots ?? [], input)
  return (value: unknown, asOf: string): boolean | null => {
    if (value === null) return input.tracking === "none" ? true : null
    const lot = byId.get(id(value) ?? "")
    if (
      !lot ||
      id(lot.productId) !== input.productId ||
      optionalId(lot.productVariantId) !== (input.variantId ?? null)
    )
      return null
    if (lot.isLocked === true || lot.isScrap === true || id(lot.ownerId)) return false
    if (lot.isLocked !== false || lot.isScrap !== false || lot.ownerId !== null) return null
    for (const raw of [lot.expirationDate, lot.removalDate]) {
      if (raw === null) continue
      const cutoff = day(raw)
      if (!cutoff) return null
      if (cutoff <= asOf) return false
    }
    return true
  }
}

/** Ignore other companies and consignments, fail closed for masked identities within this scope. */
function matchesItem(row: Item, input: StockAvailabilityInput): boolean | null {
  if (!id(row.organizationId) || !id(row.companyId)) return null
  if (!inScope(row, input)) return false
  const product = id(row.productId)
  if (!product) return null
  if (product !== input.productId || id(row.ownerId)) return false
  const variant = optionalId(row.productVariantId)
  if (variant === undefined || row.ownerId !== null) return null
  return variant === (input.variantId ?? null)
}

function stockPosition(input: StockAvailabilityInput, eligible: ReturnType<typeof lotEligibility>) {
  let onHand = 0,
    reserved = 0,
    available = 0,
    eligibleThroughDueDate = 0
  const ids = new Set<string>()
  for (const row of input.quants) {
    const matches = matchesItem(row, input)
    if (matches === false) continue
    if (matches === null || !id(row.locationId)) return null
    if (id(row.locationId) !== input.locationId) continue
    const usable = eligible(row.lotId, input.today)
    if (usable === false) continue
    const key = id(row.id)
    if (usable === null || !key || ids.has(key) || row.isOutdated !== false) return null
    const total = inventoryQuantity(row.quantity)
    const held = inventoryQuantity(row.reservedQuantity)
    const free = inventoryQuantity(row.availableQuantity)
    if (
      total == null ||
      held == null ||
      free == null ||
      total < 0 ||
      held < 0 ||
      free < 0 ||
      Math.abs(total - held - free) > epsilon
    )
      return null
    ids.add(key)
    onHand += total
    reserved += held
    available += free
    if (eligible(row.lotId, input.dueDate)) eligibleThroughDueDate += free
  }
  if (![onHand, reserved, available].every(Number.isFinite)) return null
  return { onHand, reserved, available, eligibleThroughDueDate, quantIds: [...ids] }
}

function openMovements(
  input: StockAvailabilityInput,
  eligible: ReturnType<typeof lotEligibility>,
  held: number,
) {
  const pickings = scopedIndex(input.pickings ?? [], input)
  const movements: StockMovement[] = []
  const ids = new Set<string>()
  const receiptLines = new Set<string>()
  let assigned = 0
  let pendingSale = false
  for (const row of input.moves) {
    if (row.state === "done" || row.state === "cancel" || row.state === "draft") continue
    const matches = matchesItem(row, input)
    if (matches === false) continue
    const source = id(row.locationId),
      dest = id(row.locationDestId)
    if (matches === null || !source || !dest) return null
    if (source === dest || (source !== input.locationId && dest !== input.locationId)) continue
    const incoming = dest === input.locationId
    const key = id(row.id)
    const pickingId = optionalId(row.pickingId)
    if (
      !key ||
      ids.has(key) ||
      pickingId === undefined ||
      row.isDone !== false ||
      (row.state !== "confirmed" && row.state !== "assigned")
    )
      return null
    ids.add(key)
    const picking = pickingId ? pickings.get(pickingId) : null
    if (pickingId && !picking) return null
    if (picking) {
      if (picking.state === "cancel" || picking.state === "draft") continue
      if (
        (picking.state !== "confirmed" && picking.state !== "assigned") ||
        id(picking.locationId) !== source ||
        id(picking.locationDestId) !== dest
      )
        return null
    }
    if (row.isBlocked !== false || row.scrapped !== false) return null
    const requested = inventoryQuantity(row.productUomQty)
    const staged = inventoryQuantity(row.quantityDone)
    if (
      id(row.productUom) !== input.uomId ||
      requested == null ||
      requested <= 0 ||
      staged == null ||
      staged < 0 ||
      staged > requested
    )
      return null
    const expected = day(row.dateExpected)
    const schedule = picking && picking.scheduledDate !== null ? day(picking.scheduledDate) : null
    if (!expected || schedule === undefined) return null
    // A delayed picking can push receipt back. Never promise supply before either recorded date.
    const date = schedule && (incoming ? schedule > expected : schedule < expected) ? schedule : expected
    if (incoming) {
      const usable = eligible(row.lotId, input.dueDate)
      if (usable === null) return null
      if (!usable) continue
      const line = optionalId(row.purchaseLineId)
      if (line === undefined || (line && receiptLines.has(line))) return null
      if (line) receiptLines.add(line)
    }
    // Only assign_stock_picking reserves stock. A standalone assigned move does not.
    const reserved = !incoming && picking?.state === "assigned"
    if (reserved) {
      if (
        row.state !== "assigned" ||
        (picking.pickingCode !== "outgoing" && picking.pickingCode !== "internal")
      )
        return null
      assigned += requested
    } else if (!incoming && picking && picking.saleId !== null) {
      pendingSale = true
    }
    // quantityDone is staged until validate_stock_picking. A posted partial receipt has
    // a closed move and a separate backorder, never both an open move and a receipt.
    const quantity = incoming && staged > 0 ? staged : requested
    movements.push({
      id: key,
      pickingId,
      date,
      quantity,
      direction: incoming ? "in" : "out",
      late: date > input.dueDate,
      overdue: date < input.today,
      reserved,
    })
  }
  // An off-primary sale can already hold a reservation before picking assignment.
  // Without a unique reservation link, do not subtract a possible hold a second time.
  if (assigned > held + epsilon || (pendingSale && held - assigned > epsilon)) return null
  return movements.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}

/**
 * Use complete, authorised collections and an eligible location only. No order totals
 * or synthetic stock move lines are joined to the movements already owned by Stock.
 * null means this scope cannot substantiate a dated balance.
 */
export function projectStockAvailability(input: StockAvailabilityInput): StockAvailability | null {
  if (
    input.companyId <= 0n ||
    input.organizationId <= 0n ||
    id(input.productId) !== input.productId ||
    id(input.locationId) !== input.locationId ||
    id(input.uomId) !== input.uomId ||
    id(input.variantId) !== input.variantId ||
    !validDay(input.today) ||
    !validDay(input.dueDate) ||
    input.today > input.dueDate ||
    !Number.isFinite(input.quantity) ||
    input.quantity < 0 ||
    (input.tracking !== "none" && input.tracking !== "lot")
  )
    return null
  const eligible = lotEligibility(input)
  const stock = stockPosition(input, eligible)
  if (!stock) return null
  const movements = openMovements(input, eligible, stock.reserved)
  if (!movements) return null
  const deltas = new Map<string, number>()
  for (const move of movements) {
    if (move.late || move.reserved || (move.direction === "in" && move.overdue)) continue
    const date = move.overdue ? input.today : move.date
    const delta = move.direction === "in" ? move.quantity : -move.quantity
    deltas.set(date, (deltas.get(date) ?? 0) + delta)
  }
  let projected = stock.eligibleThroughDueDate
  let firstShortageDate: string | null = null
  for (const [date, delta] of deltas) {
    projected += delta
    if (!Number.isFinite(projected)) return null
    if (projected < -epsilon) firstShortageDate ??= date
  }
  const short = input.quantity - projected
  if (!Number.isFinite(short)) return null
  const shortage = short > epsilon ? short : 0
  if (shortage > 0) firstShortageDate ??= input.dueDate
  return { ...stock, projected, movements, shortage, firstShortageDate }
}
