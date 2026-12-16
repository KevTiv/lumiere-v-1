import test from "node:test"
import assert from "node:assert/strict"
import {
  isPlanningLocation,
  projectStockAvailability,
  type StockAvailabilityInput,
} from "./stock-availability"

const scope = { organizationId: 7n, companyId: 4097n }
const item = {
  organizationId: 7,
  companyId: 4097,
  productId: 44,
  productVariantId: null,
  ownerId: null,
  lotId: null,
}
const quant = {
  ...item,
  id: 21,
  locationId: 9,
  quantity: 12,
  reservedQuantity: 4,
  availableQuantity: 8,
  isOutdated: false,
}
const receipt = {
  ...item,
  id: 40,
  productUom: 13,
  productUomQty: 5,
  quantityDone: 0,
  locationId: 6,
  locationDestId: 9,
  state: "confirmed",
  pickingId: 32,
  purchaseLineId: 800,
  isBlocked: false,
  scrapped: false,
  isDone: false,
  dateExpected: { microsSinceUnixEpoch: Date.parse("2026-12-17") * 1000 },
}
const picking = {
  organizationId: 7,
  companyId: 4097,
  id: 32,
  locationId: 6,
  locationDestId: 9,
  pickingCode: "incoming",
  state: "confirmed",
  scheduledDate: null,
  saleId: null,
}
const demand = {
  ...receipt,
  id: 41,
  pickingId: null,
  purchaseLineId: null,
  locationId: 9,
  locationDestId: 11,
  dateExpected: "2026-12-14",
  productUomQty: 4,
}
function project(extra: Partial<StockAvailabilityInput> = {}) {
  return projectStockAvailability({
    ...scope,
    productId: "44",
    locationId: "9",
    uomId: "13",
    tracking: "none",
    today: "2026-12-12",
    dueDate: "2026-12-15",
    quantity: 12,
    moves: [receipt],
    pickings: [picking],
    quants: [quant],
    ...extra,
  })
}

test("HTTP stock projection separates free stock and expected supply, with the exact receipt link", () => {
  assert.deepEqual(project(), {
    onHand: 12,
    reserved: 4,
    available: 8,
    eligibleThroughDueDate: 8,
    projected: 8,
    shortage: 4,
    firstShortageDate: "2026-12-15",
    quantIds: ["21"],
    movements: [
      {
        id: "40",
        date: "2026-12-17",
        pickingId: "32",
        quantity: 5,
        direction: "in",
        late: true,
        overdue: false,
        reserved: false,
      },
    ],
  })
  const later = project({ dueDate: "2026-12-18" })
  assert.equal(later?.projected, 13)
  assert.equal(later?.shortage, 0)
  assert.equal(later?.available, 8)
  assert.equal(project({ quantity: 8 })?.firstShortageDate, null)
  assert.equal(project({ quantity: 0 })?.shortage, 0)
  assert.equal(project({ moves: [], quants: [] })?.shortage, 12)
})

test("consignment, variants and unrelated companies do not leak into the selected location", () => {
  const quants = [
    quant,
    { ...quant, companyId: 4098 },
    { ...quant, organizationId: 8 },
    { ...quant, ownerId: 2 },
    { ...quant, locationId: 10 },
    { ...quant, id: "9007199254740997", productVariantId: "9007199254740995" },
  ]
  assert.deepEqual(
    project({ quants, moves: [receipt, { ...demand, companyId: 4098 }, { ...demand, ownerId: 8 }] }),
    project(),
  )
  assert.deepEqual(project({ quants, variantId: "9007199254740995" })?.quantIds, ["9007199254740997"])
})

test("missing field access, duplicate, stale and inconsistent stock cannot produce a zero or an estimate", () => {
  for (const change of [
    { ownerId: undefined },
    { lotId: undefined },
    { productVariantId: undefined },
    { isOutdated: true },
    { id: 9007199254740996 },
    { availableQuantity: 9 },
    { reservedQuantity: -1 },
    { quantity: NaN },
  ]) {
    assert.equal(project({ quants: [{ ...quant, ...change }] }), null)
  }
  assert.equal(project({ quants: [quant, quant] }), null)
  assert.equal(project({ tracking: "serial" }), null)
  assert.equal(project({ quantity: Infinity }), null)
  assert.equal(project({ dueDate: "2026-02-31", today: "2026-01-01" }), null)
  assert.equal(project({ dueDate: "2026-12-11" }), null)
})

test("only assigned pickings reserve outgoing stock, independent standalone demand remains unreserved", () => {
  const dispatch = {
    ...picking,
    locationId: 9,
    locationDestId: 11,
    pickingCode: "outgoing",
    state: "assigned",
  }
  const assigned = { ...demand, pickingId: 32, state: "assigned" }
  assert.equal(project({ moves: [assigned], pickings: [dispatch] })?.projected, 8)
  assert.equal(project({ moves: [{ ...assigned, pickingId: null }] })?.projected, 4)
  assert.equal(project({ moves: [{ ...assigned, productUomQty: 6 }], pickings: [dispatch] }), null)
  assert.equal(
    project({
      moves: [{ ...demand, pickingId: 32 }],
      pickings: [{ ...dispatch, state: "confirmed", saleId: 123 }],
    }),
    null,
  )
})

test("only open eligible movements enter the forecast, with late or missed receipts shown separately", () => {
  for (const state of ["cancel", "done", "draft"]) {
    assert.deepEqual(project({ moves: [{ ...receipt, state }] })?.movements, [])
  }
  assert.deepEqual(project({ pickings: [{ ...picking, state: "cancel" }] })?.movements, [])
  assert.equal(project({ moves: [{ ...receipt, dateExpected: "2026-12-11" }] })?.projected, 8)
  assert.equal(project({ moves: [{ ...demand, dateExpected: "2026-12-11" }] })?.projected, 4)
  assert.equal(
    project({ pickings: [{ ...picking, scheduledDate: "2026-12-19" }], dueDate: "2026-12-18" })?.projected,
    8,
  )
  assert.equal(project({ pickings: [] }), null)
  assert.equal(project({ moves: [{ ...receipt, productUom: 33 }] }), null)
  assert.equal(project({ moves: [{ ...receipt, isBlocked: true }] }), null)
  assert.equal(project({ moves: [receipt, { ...receipt, id: 90 }] }), null)
  assert.equal(project({ moves: [receipt, receipt] }), null)
})

test("staged quantities are pending until validation and posted partial receipts count only a new open backorder", () => {
  const partial = { ...receipt, state: "assigned", dateExpected: "2026-12-13", quantityDone: 2 }
  assert.equal(project({ moves: [partial], pickings: [{ ...picking, state: "assigned" }] })?.projected, 10)
  const posted = { ...partial, state: "done", isDone: true }
  const backorder = { ...receipt, id: 100, dateExpected: "2026-12-14", productUomQty: 3, pickingId: 101 }
  const result = project({
    quants: [{ ...quant, quantity: 14, availableQuantity: 10 }],
    moves: [posted, backorder],
    pickings: [{ ...picking, id: 101 }],
  })
  assert.equal(result?.projected, 13)
  assert.deepEqual(
    result?.movements.map((move) => move.id),
    ["100"],
  )
})

test("an earlier deficit survives a later receipt; same day events settle together", () => {
  const out = { ...demand, productUomQty: 10 }
  const result = project({ moves: [receipt, out], quantity: 1, dueDate: "2026-12-18" })
  assert.equal(result?.firstShortageDate, "2026-12-14")
  assert.equal(result?.shortage, 0)
  assert.equal(
    project({ moves: [{ ...receipt, dateExpected: "2026-12-14" }, out], quantity: 1 })?.firstShortageDate,
    null,
  )
})

test("lot restrictions and expiry are verified through the requested day", () => {
  const lot = {
    ...item,
    id: 81,
    expirationDate: "2026-12-14",
    removalDate: null,
    isLocked: false,
    isScrap: false,
  }
  const tracked = { tracking: "lot", quants: [{ ...quant, lotId: 81 }], moves: [] }
  const result = project({ ...tracked, lots: [lot] })
  assert.equal(result?.available, 8)
  assert.equal(result?.eligibleThroughDueDate, 0)
  assert.equal(result?.shortage, 12)
  assert.equal(project({ ...tracked, lots: [{ ...lot, isLocked: true }] })?.available, 0)
  assert.equal(project({ ...tracked, lots: [{ ...lot, removalDate: "2026-12-11" }] })?.available, 0)
  assert.equal(project({ ...tracked, lots: [{ ...lot, companyId: 9 }] }), null)
  assert.equal(project({ ...tracked, lots: [{ ...lot, expirationDate: undefined }] }), null)
  assert.equal(project(tracked), null)
})

test("QC, scrap, inactive and company mismatched locations cannot supply a request", () => {
  const location = { ...scope, id: 9, usage: "internal", scrapLocation: false, active: true }
  const warehouse = { ...scope, id: 33, whQcStockLocId: null }
  assert.equal(isPlanningLocation(location, [warehouse], scope), true)
  for (const change of [
    { active: false },
    { usage: "quarantine" },
    { companyId: 4098n },
    { scrapLocation: true },
    { scrapLocation: undefined },
  ]) {
    assert.equal(isPlanningLocation({ ...location, ...change }, [warehouse], scope), false)
  }
  assert.equal(isPlanningLocation(location, [{ ...warehouse, whQcStockLocId: 9 }], scope), false)
  assert.equal(isPlanningLocation(location, [{ ...warehouse, whQcStockLocId: undefined }], scope), false)
})

test("invalid calendar days and ambiguous selectors cannot look like empty stock", () => {
  assert.equal(project({ moves: [{ ...receipt, dateExpected: "2026-02-31" }] }), null)
  for (const change of [{ productId: "044" }, { locationId: " 9" }, { uomId: "13.0" }, { variantId: "0005" }])
    assert.equal(project(change), null)
})
