import assert from "node:assert/strict"
import test from "node:test"
import { stockCoverage, warehouseWorkload } from "./warehouse-operations-model"

const scope = { organizationId: 1n, companyId: 2n }
const main = { ...scope, id: 4n, usage: "internal", active: true, scrapLocation: false, name: "Main" }
const locations = [
  main,
  { ...main, id: 5n, name: "Reserve" },
  { ...scope, id: 6n, usage: "customer", name: "Customer" },
  { ...scope, id: 7n, usage: "supplier", companyId: null },
  { ...scope, id: 8n, usage: "production" },
  { ...scope, id: 9n, usage: "internal", companyId: 42n },
]
const picking = {
  ...scope,
  id: 12n,
  name: "PO-1204",
  state: "assigned",
  scheduledDate: "2026-12-01T22:30:00Z",
  locationId: 7n,
  locationDestId: 4n,
}
const quant = {
  ...scope,
  id: 30n,
  productId: 3n,
  locationId: 4n,
  productVariantId: null,
  lotId: null,
  ownerId: null,
  isOutdated: false,
  quantity: 12,
  reservedQuantity: 4,
  availableQuantity: 8,
}
const receipt = {
  ...scope,
  id: 10n,
  productId: 3n,
  productVariantId: null,
  ownerId: null,
  state: "done",
  scrapped: false,
  locationId: 7n,
  locationDestId: 4n,
  date: "2026-10-10",
  productUom: 13n,
  quantityDone: 30,
}
const sale = { ...receipt, id: 11n, locationId: 4n, locationDestId: 6n, quantityDone: 4, date: "2026-11-02" }
const sources = {
  locations,
  quants: [quant],
  lots: [],
  moves: [receipt, sale],
  warehouses: [{ ...scope, id: 15n, whQcStockLocId: null }],
  products: [
    { organizationId: 1n, id: 3n, name: "Feed", active: true, type: "product", uomId: 13n, tracking: "none" },
  ],
  units: [{ organizationId: 1n, id: 13n, isActive: true, symbol: "kg" }],
}
const today = "2026-12-01"

test("group at the receiving or picking location in the selected timezone and link exact open transfers", () => {
  const transfers = [
    picking,
    { ...picking, id: 13n, state: "waiting", locationId: 4n, locationDestId: 6n },
    { ...picking, id: 14n, state: "confirmed", locationId: 4n, locationDestId: 5n },
    { ...picking, id: 15n, state: "cancel" },
    { ...picking, id: 16n, state: "done" },
    { ...picking, id: 17n, state: "draft" },
    { ...picking, id: 18n, companyId: 5n },
    { ...picking, id: 19n, organizationId: 5n },
    { ...picking, id: 20n, locationDestId: 9n },
    { ...picking, id: 21n, scheduledDate: null },
  ]
  const schedule = warehouseWorkload(scope, transfers, locations, "Africa/Kigali")!
  assert.equal(schedule.groups.length, 2)
  assert.equal(schedule.incomplete, true)
  const [day, undated] = schedule.groups
  assert.equal(day!.day, "2026-12-02")
  assert.equal(day!.location, "Main")
  assert.deepEqual(day!.receive, [{ id: "12", reference: "PO-1204", ready: true }])
  assert.equal(day!.deliver[0]?.ready, false)
  assert.equal(day!.internal[0]?.id, "14")
  assert.equal(undated!.day, null)
  const earlier = warehouseWorkload(scope, transfers, locations, "UTC", {
    startMs: null,
    endMs: Date.parse(picking.scheduledDate),
  })!
  assert.equal(earlier.groups.length, 0)
  assert.equal(warehouseWorkload(scope, [picking, picking], locations, "UTC"), null)
})

test("stock cover counts issues over complete days, only once, in the same scope, location, variant and unit", () => {
  const moves = [
    receipt,
    sale,
    { ...sale, id: 12n, locationDestId: 8n, quantityDone: 2 },
    { ...sale, id: 13n, locationDestId: 5n, date: "2026-11-05" },
    { ...sale, id: 14n, companyId: 88n },
    { ...sale, id: 15n, productVariantId: 55n },
    { ...sale, id: 16n, ownerId: 8n },
    { ...sale, id: 17n, date: today },
    { ...sale, id: 18n, state: "cancel" },
    { ...sale, id: 19n, scrapped: true },
    { ...sale, id: 20n, locationId: 5n },
  ]
  const result = stockCoverage(
    scope,
    { ...sources, moves, quants: [quant, { ...quant, id: 31n, companyId: 99n }] },
    today,
  )!
  assert.equal(result.incomplete, false)
  assert.deepEqual(result.positions, [
    {
      key: "3//4",
      product: "Feed",
      location: "Main",
      unit: "kg",
      available: 8,
      quantIds: ["30"],
      issues: ["11", "12"],
      consumed: 6,
      days: 40,
      last: { date: today, id: "17" },
    },
  ])
})

test("unknown units, short history, zero usage and unverified dates never produce a rate", () => {
  const invalidCases = [
    [sale],
    [receipt],
    [receipt, { ...sale, productUom: 15n }],
    [receipt, { ...sale, date: null }],
    [receipt, { ...sale, date: "2026-12-04" }],
    [receipt, { ...sale, quantityDone: null }],
    [receipt, { ...sale, locationDestId: 9n }],
  ]
  for (const moves of invalidCases) {
    const row = stockCoverage(scope, { ...sources, moves }, today)?.positions[0]
    assert.equal(row?.days, null)
  }
  assert.equal(stockCoverage(scope, { ...sources, moves: [receipt] }, today)?.positions[0]?.consumed, 0)
  assert.equal(stockCoverage(scope, { ...sources, moves: [sale, sale] }, today), null)
})

test("activity and current availability exclude quarantine, foreign, stale and masked inventory", () => {
  assert.deepEqual(
    stockCoverage(scope, { ...sources, warehouses: [{ ...scope, id: 15n, whQcStockLocId: 4n }] }, today)
      ?.positions,
    [],
  )
  assert.deepEqual(
    stockCoverage(scope, { ...sources, quants: [{ ...quant, isOutdated: true }] }, today)?.positions,
    [],
  )
  assert.deepEqual(
    stockCoverage(scope, { ...sources, quants: [{ ...quant, organizationId: 2n }] }, today)?.positions,
    [],
  )
  assert.equal(
    stockCoverage(scope, { ...sources, quants: [{ ...quant, productVariantId: undefined }] }, today),
    null,
  )
})
