import { getRowField as field, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { stbTimestampToExactIso } from "@lumiere/erp-shared/stb-timestamp"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import {
  isPlanningLocation,
  projectStockAvailability,
  type StockAvailabilityInput,
} from "@lumiere/erp-shared/stock-availability"
import type { ReviewedStockDraft } from "../../../lib/reviewed-stock-draft"

type Rows = readonly RowValueMap[]
type Scope = Pick<StockAvailabilityInput, "organizationId" | "companyId">
export interface SourcingRequest {
  input: StockAvailabilityInput
  shortfall: number
}

const id = (value: unknown) => (parseStrictU64(value) || undefined)?.toString()
const optional = (value: unknown) =>
  value === null ||
  (value != null && typeof value === "object" && "none" in value && Object.keys(value).length === 1)
const validQuantity = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
const inScope = (row: RowValueMap, scope: Scope, shared = false) => {
  const company = field(row, "companyId")
  return (
    parseStrictU64(field(row, "organizationId")) === scope.organizationId &&
    (parseStrictU64(company) === scope.companyId || (shared && optional(company)))
  )
}

// Mirror the ERP's Monday–Friday lead-time estimate. Zero means available today.
export function estimatedDelivery(today: string, days: number) {
  const d = new Date(today + "T00:00:00Z")
  if (
    !Number.isSafeInteger(days) ||
    days < 0 ||
    !Number.isFinite(d.getTime()) ||
    d.toISOString().slice(0, 10) !== today
  )
    return null
  if (days === 0) return today
  const weekday = d.getUTCDay()
  const offset = weekday === 6 ? 2 : weekday === 0 ? 1 : 0
  const workingDays = days - (offset ? 1 : 0)
  const weekends = Math.floor(((offset ? 0 : weekday - 1) + workingDays) / 5)
  d.setUTCDate(d.getUTCDate() + offset + workingDays + 2 * weekends)
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0, 10) : null
}

function termDate(value: unknown) {
  if (optional(value)) return null
  const timestamp =
    (typeof value === "number" && Number.isSafeInteger(value)) ||
    (typeof value === "string" && /^\d+$/.test(value))
      ? { microsSinceUnixEpoch: value }
      : value
  return stbTimestampToExactIso(timestamp)?.slice(0, 10) ?? undefined
}

/** Compare offers effective on the order date. Keep prices in their own currency and purchasing unit. */
export function supplierOptions(
  { input, shortfall }: SourcingRequest,
  data: { products: Rows; contacts: Rows; suppliers: Rows; currencies: Rows },
) {
  const product = data.products.find(
    (row) =>
      id(row.id) === input.productId && parseStrictU64(field(row, "organizationId")) === input.organizationId,
  )
  if (
    !product ||
    !validQuantity(shortfall) ||
    shortfall === 0 ||
    field(product, "purchaseOk") !== true ||
    id(field(product, "uomId")) !== input.uomId ||
    id(field(product, "uomPoId")) !== input.uomId
  )
    return []
  const vendors = new Map(
    data.contacts.flatMap((row) => {
      const key = id(row.id)
      return key &&
        inScope(row, input, true) &&
        field(row, "isVendor") === true &&
        typeof row.name === "string" &&
        row.name.trim()
        ? [[key, row.name] as const]
        : []
    }),
  )
  const codes = new Map(
    data.currencies.flatMap((row) => {
      const key = id(row.id)
      return key && typeof row.code === "string" && /^[A-Z]{3}$/.test(row.code)
        ? [[key, row.code] as const]
        : []
    }),
  )
  return data.suppliers
    .flatMap((row) => {
      if (!inScope(row, input, true) || field(row, "isActive") !== true) return []
      const template = field(row, "productTmplId")
      const productId = field(row, "productId")
      // A masked ID cannot be assumed to be a template-wide offer.
      if (
        !(optional(template) || id(template) === input.productId) ||
        !(optional(productId) || id(productId) === input.productId) ||
        (optional(template) && optional(productId))
      )
        return []
      const from = termDate(field(row, "dateStart"))
      const until = termDate(field(row, "dateEnd"))
      if (
        from === undefined ||
        until === undefined ||
        (from && from > input.today) ||
        (until && until < input.today)
      )
        return []
      const offerId = id(row.id)
      const vendorId = id(field(row, "partnerId"))
      const currencyId = id(field(row, "currencyId"))
      const vendor = vendorId && vendors.get(vendorId)
      const currency = currencyId && codes.get(currencyId)
      const minimum = field(row, "minQty")
      const price = row.price
      const arrival = typeof row.delay === "number" ? estimatedDelivery(input.today, row.delay) : null
      if (
        !offerId ||
        !vendorId ||
        !vendor ||
        !currencyId ||
        !currency ||
        !validQuantity(minimum) ||
        !validQuantity(price) ||
        !arrival
      )
        return []
      const quantity = Math.max(shortfall, minimum)
      const total = quantity * price
      return Number.isFinite(total)
        ? [
            {
              offerId,
              vendorId,
              vendor,
              currencyId,
              currency,
              minimum,
              quantity,
              price,
              total,
              arrival,
              from,
              until,
            },
          ]
        : []
    })
    .sort((a, b) => a.arrival.localeCompare(b.arrival) || a.vendor.localeCompare(b.vendor))
}

/** No active rule requires no reserve. A malformed rule cannot support a stock decision. */
export function stockMinimum(input: StockAvailabilityInput, rules: Rows, locationId = input.locationId) {
  let minimum = 0
  for (const rule of rules) {
    if (!inScope(rule, input) || rule.active === false) continue
    const product = id(field(rule, "productId"))
    const location = id(field(rule, "locationId"))
    if (!product || !location) return null
    if (product !== input.productId || location !== locationId) continue
    const threshold = field(rule, "productMinQty")
    if (!id(rule.id) || rule.active !== true || !validQuantity(threshold)) return null
    minimum = Math.max(minimum, threshold)
  }
  return minimum
}

/** Only configured resupply warehouses can donate. Retain the minimum throughout the entire horizon. */
export function transferOptions(
  { input, shortfall }: SourcingRequest,
  data: { warehouses: Rows; locations: Rows; rules: Rows },
) {
  const warehouses = data.warehouses.filter((row) => inScope(row, input) && row.active === true)
  const destinations = warehouses.filter((row) => id(field(row, "lotStockId")) === input.locationId)
  if (destinations.length !== 1 || !destinations[0]) return []
  const network = field(destinations[0], "resupplyWhIds")
  const arrival = estimatedDelivery(input.today, 1)
  if (!Array.isArray(network) || !arrival || !validQuantity(shortfall) || shortfall === 0) return []
  const sources = new Set(network.map(id).filter(Boolean))
  const locations = new Map(
    data.locations
      .filter((row) => isPlanningLocation(row, data.warehouses, input))
      .map((row) => [id(row.id), row]),
  )
  return warehouses
    .flatMap((warehouse) => {
      const locationId = id(field(warehouse, "lotStockId"))
      const source = locations.get(locationId)
      if (
        !locationId ||
        !source ||
        !sources.has(id(warehouse.id)) ||
        locationId === input.locationId ||
        typeof source.name !== "string" ||
        !source.name.trim()
      )
        return []
      const minimum = stockMinimum(input, data.rules, locationId)
      if (minimum === null) return []
      const projection = projectStockAvailability({ ...input, locationId, quantity: 0 })
      if (!projection) return []
      // A transfer can leave today only from currently free stock. Preserve capacity for
      // all unreserved outflows, even if an expected receipt at the donor slips.
      const committed = projection.movements.reduce(
        (sum, move) => (move.direction === "out" && !move.late && !move.reserved ? sum + move.quantity : sum),
        0,
      )
      const spare = projection.eligibleThroughDueDate - committed - minimum
      if (!Number.isFinite(spare) || spare <= 0) return []
      const quantity = Math.min(shortfall, spare)
      return [
        {
          locationId,
          name: source.name,
          minimum,
          quantity,
          remaining: shortfall - quantity,
          available: projection.eligibleThroughDueDate,
          committed,
          arrival,
        },
      ]
    })
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name))
}

type SupplyOption = ReturnType<typeof supplierOptions>[number] | ReturnType<typeof transferOptions>[number]

/** Only send the reviewed terms. Never copy stock rows, masked fields or display labels into a command. */
export function reviewStockOption(
  { input, shortfall }: SourcingRequest,
  option: SupplyOption,
): ReviewedStockDraft | null {
  if (option.arrival < input.today || option.arrival > input.dueDate) return null
  return {
    productId: input.productId,
    variantId: input.variantId ?? null,
    uomId: input.uomId,
    locationId: input.locationId,
    today: input.today,
    dueDate: input.dueDate,
    quantity: input.quantity,
    shortfall,
    draftQuantity: option.quantity,
    arrival: option.arrival,
    source:
      "offerId" in option
        ? {
            kind: "purchase",
            offerId: option.offerId,
            vendorId: option.vendorId,
            currencyId: option.currencyId,
            unitPrice: option.price,
            minimum: option.minimum,
          }
        : {
            kind: "transfer",
            locationId: option.locationId,
            minimum: option.minimum,
            available: option.available,
            committed: option.committed,
          },
  }
}
