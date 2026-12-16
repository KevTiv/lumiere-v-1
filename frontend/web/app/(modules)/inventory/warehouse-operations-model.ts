import type { QueryRow } from "@lumiere/api-client"
import {
  historyDateAt,
  isHistoryTimestampInRange,
  type HistoryBounds,
} from "@lumiere/erp-shared/history-period"
import { projectStockAvailability } from "@lumiere/erp-shared/stock-availability"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { getRowField, unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import { moduleHistoryTimestampMs } from "@lumiere/ui/lib/module-history-filter"
import { isReadyTransfer, isWaitingTransfer } from "./transfer-kpis"
import { warehouseTransferRows } from "./warehouse-workspace"
import { planningLocations, planningProducts } from "./stock-availability-selection"
import type { AvailabilityScope as WarehouseScope } from "./use-availability-source"

type Rows = readonly QueryRow[]
const field = (row: QueryRow, key: string) => unwrapEntityValue(getRowField(row, key))
const id = (row: QueryRow, key = "id") => (parseStrictU64(getRowField(row, key)) || undefined)?.toString()
const label = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null)

/** Nullable locations can be shared. A missing company key is not a shared location. */
function index(rows: Rows, scope: WarehouseScope, mode: "org" | "company" | "location" = "company") {
  const result = new Map<string, QueryRow>()
  for (const row of rows) {
    const org = parseStrictU64(getRowField(row, "organizationId"))
    if (!org || scope.organizationId <= 0n || scope.companyId <= 0n) return null
    if (org !== scope.organizationId) continue
    const company = field(row, "companyId")
    if (mode !== "org" && !(mode === "location" && company === null)) {
      if (!parseStrictU64(company)) return null
      if (parseStrictU64(company) !== scope.companyId) continue
    }
    const key = id(row)
    if (!key || result.has(key)) return null
    result.set(key, row)
  }
  return result
}

export const tasks = ["receive", "deliver", "internal"] as const
export type HandlingTask = (typeof tasks)[number]
interface Picking {
  id: string
  reference: string
  ready: boolean
}
interface Workload {
  key: string
  day: string | null
  location: string
  receive: Picking[]
  deliver: Picking[]
  internal: Picking[]
}

/** One picking per handling site. Receive at destination, pick outbound/internal at source. */
export function warehouseWorkload(
  scope: WarehouseScope,
  transfers: Rows,
  locations: Rows,
  timeZone: string,
  bounds?: HistoryBounds,
) {
  const pickings = index(transfers, scope)
  const sites = index(locations, scope, "location")
  if (!pickings || !sites) return null
  const open = Array.from(pickings.values()).filter((row) => isReadyTransfer(row) || isWaitingTransfer(row))
  const work = new Map<string, Workload>()
  let incomplete = Array.from(pickings.values()).some((row) => !label(field(row, "state")))
  for (const row of warehouseTransferRows(open, Array.from(sites.values()))) {
    const ms = moduleHistoryTimestampMs(field(row, "scheduledDate"), timeZone, "microseconds")
    if (bounds && !isHistoryTimestampInRange(ms, bounds)) {
      if (ms === null) incomplete = true
      continue
    }
    const task = row.warehouseTransferTask
    if (task !== "receive" && task !== "deliver" && task !== "internal") {
      incomplete = true
      continue
    }
    const day = ms === null ? null : historyDateAt(ms, timeZone)
    const site = id(row, task === "receive" ? "locationDestId" : "locationId")
    if (!site) {
      incomplete = true
      continue
    }
    const name = label(task === "receive" ? row.warehouseDestinationName : row.warehouseLocationName)
    const key = [day, site].join("/")
    const entry: Workload = work.get(key) ?? {
      key,
      day,
      location: name ?? "#" + site,
      receive: [],
      deliver: [],
      internal: [],
    }
    const pickingId = id(row)!
    entry[task].push({
      id: pickingId,
      reference: label(row.name) ?? "#" + pickingId,
      ready: isReadyTransfer(row),
    })
    work.set(key, entry)
  }
  const groups = Array.from(work.values()).sort((a, b) => {
    if (a.day === b.day) return a.location.localeCompare(b.location)
    if (!a.day) return 1
    return b.day ? a.day.localeCompare(b.day) : -1
  })
  return { groups, incomplete }
}

type StockSources = {
  locations: Rows
  quants: Rows
  warehouses: Rows
  products: Rows
  units: Rows
  moves: Rows
  lots: Rows
}
interface Position {
  key: string
  product: string
  location: string
  unit: string
  available: number
  quantIds: string[]
  last: { date: string; id: string } | null
  issues: string[]
  consumed: number | null
  days: number | null
}

const DAY = 86_400_000
export const COVER_DAYS = 30

/** Never combine variants or turn a masked variant ID into a base product. */
function productKey(row: QueryRow) {
  const product = id(row, "productId")
  const variant = field(row, "productVariantId") === null ? "" : id(row, "productVariantId")
  return product && variant !== undefined ? { product, variant } : null
}

/** Use the last 30 complete UTC days. A movement before the window establishes history. */
export function stockCoverage(scope: WarehouseScope, sources: StockSources, today: string) {
  const end = Date.parse(today)
  const start = end - COVER_DAYS * DAY
  const locations = index(sources.locations, scope, "location")
  const productRows = index(sources.products, scope, "org")
  const units = index(sources.units, scope, "org")
  const lots = index(sources.lots, scope)
  const quants = index(sources.quants, scope)
  const moves = index(sources.moves, scope)
  if (!locations || !productRows || !units || !quants || !moves || !lots || !Number.isFinite(end)) return null

  const groups = new Map<string, QueryRow[]>()
  const products = new Map(
    planningProducts(sources.products, sources.units, scope).map((product) => [product.value, product]),
  )
  const eligible = new Map(
    planningLocations(sources.locations, sources.warehouses, scope).map((site) => [site.value, site.label]),
  )
  let incomplete = false
  for (const quant of quants.values()) {
    const product = productKey(quant)
    const site = id(quant, "locationId")
    if (!product || !site) return null
    if (!eligible.has(site)) {
      if (!locations.has(site)) incomplete = true
      continue
    }
    const key = [product.product, product.variant, site].join("/")
    const rows = groups.get(key) ?? []
    rows.push(quant)
    groups.set(key, rows)
  }

  type Usage = {
    last: Position["last"]
    earliest: number
    issues: string[]
    consumed: number
    valid: boolean
  }
  const history = new Map<string, Usage>()
  for (const [moveId, move] of moves) {
    const state = field(move, "state")
    if (typeof state !== "string") return null
    if (state.toLowerCase() !== "done") continue
    const product = productKey(move)
    const from = id(move, "locationId")
    const to = id(move, "locationDestId")
    if (!product || !from || !to) return null
    const date = moduleHistoryTimestampMs(field(move, "date"), "UTC", "microseconds")
    const quantity = field(move, "quantityDone")
    const target = locations.get(to)
    const destination = target && field(target, "usage")
    for (const site of new Set([from, to])) {
      const key = [product.product, product.variant, site].join("/")
      if (!groups.has(key)) continue
      const usage: Usage = history.get(key) ?? {
        last: null,
        earliest: Infinity,
        issues: [],
        consumed: 0,
        valid: true,
      }
      history.set(key, usage)
      if (
        date === null ||
        date >= end + DAY ||
        typeof quantity !== "number" ||
        !Number.isFinite(quantity) ||
        quantity < 0 ||
        typeof destination !== "string" ||
        field(move, "ownerId") === undefined ||
        typeof field(move, "scrapped") !== "boolean"
      ) {
        usage.valid = false
        continue
      }
      if (quantity === 0 || field(move, "ownerId") !== null) continue
      const day = historyDateAt(date)
      if (!usage.last || usage.last.date < day) usage.last = { date: day, id: moveId }
      usage.earliest = Math.min(usage.earliest, date)
      if (
        from !== site ||
        date < start ||
        date >= end ||
        field(move, "scrapped") ||
        (destination !== "customer" && destination !== "production")
      )
        continue
      const source = products.get(product.product)
      if (!source || source.uomId !== id(move, "productUom")) usage.valid = false
      else {
        usage.consumed += quantity
        usage.issues.push(moveId)
      }
    }
  }

  const positions: Position[] = []
  for (const [key, rows] of groups) {
    const [productId, variantId, locationId] = key.split("/")
    const product = products.get(productId!)
    const site = eligible.get(locationId!)
    if (!product || !site) {
      incomplete = true
      continue
    }
    // Bound the lot join to this position. Never re-index all lots for every product.
    const lotIds = new Set(rows.map((row) => id(row, "lotId")))
    const positionLots = Array.from(lotIds).flatMap((key) => (key && lots.has(key) ? [lots.get(key)!] : []))
    const free = projectStockAvailability({
      ...scope,
      productId: productId!,
      locationId: locationId!,
      variantId: variantId || undefined,
      tracking: product.tracking,
      uomId: product.uomId,
      today,
      dueDate: today,
      quantity: 0,
      quants: rows,
      moves: [],
      lots: positionLots,
    })
    if (!free || !free.quantIds.length) {
      incomplete = true
      continue
    }
    if (free.onHand <= 0) continue
    const usage = history.get(key)
    if (usage?.valid === false) incomplete = true
    const consumed =
      usage?.valid && Number.isFinite(usage.consumed) && usage.earliest <= start ? usage.consumed : null
    const days = consumed ? (free.available * COVER_DAYS) / consumed : null
    const name = product.label
    positions.push({
      key,
      product: variantId ? name + " · #" + variantId : name,
      location: site,
      unit: product.unit,
      available: free.available,
      quantIds: free.quantIds,
      last: usage?.valid ? usage.last : null,
      issues: consumed && usage ? usage.issues : [],
      consumed,
      days: days !== null && Number.isFinite(days) ? days : null,
    })
  }
  positions.sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || a.product.localeCompare(b.product))
  return { positions, incomplete }
}
