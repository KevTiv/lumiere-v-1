import assert from "node:assert/strict"
import test from "node:test"
import { vendorPerformance } from "./vendor-performance"

const scope = { companyId: 7n, organizationId: 5n }
const owner = { companyId: 7, organizationId: 5 }
const product = { productId: 30, productVariantId: null, productUom: 2 }
const order = {
  ...owner,
  id: "9007199254740993",
  name: "PO-01",
  partnerId: "9007199254740995",
  currencyId: 3,
  state: { tag: "Purchase" },
  dateOrder: { microsSinceUnixEpoch: Date.parse("2026-03-10") * 1000 },
}
const latest = {
  ...order,
  name: "PO-02",
  state: { tag: "Done" },
  id: "9007199254740994",
  dateOrder: "2026-03-20",
}
const line = {
  ...owner,
  ...product,
  id: 21,
  orderId: order.id,
  partnerId: order.partnerId,
  currencyId: 3,
  state: "Draft",
  displayType: null,
  priceUnit: 4,
  productQty: 4,
  qtyReceived: 4,
  datePlanned: "2026-03-15",
}
const subsequent = { ...line, id: 22, orderId: latest.id, priceUnit: 7, qtyReceived: 0 }
const picking = {
  ...owner,
  id: 101,
  purchaseId: order.id,
  name: "IN-1",
  pickingCode: "incoming",
  state: "done",
  isReturn: false,
  dateDone: "2026-03-15T21:40:00Z",
}
const move = {
  ...owner,
  ...product,
  id: 91,
  purchaseLineId: 21,
  quantityDone: 4,
  pickingId: 101,
  isDone: true,
  scrapped: false,
  state: "done",
}
const purchases = { ...scope, orders: [order, latest], lines: [line, subsequent] }
const receipts = { pickings: [picking], moves: [move] }

test("compares the two latest distinct UTC dates, weighting the day's prices by quantity with each source line", () => {
  const [vendor] = vendorPerformance({
    ...purchases,
    lines: [subsequent, line, { ...subsequent, id: 23, productQty: 2, priceUnit: 1 }],
  })
  assert.equal(vendor.vendorId, order.partnerId)
  assert.equal(vendor.lineCount, 3)
  assert.deepEqual(vendor.deliveries, [])
  const [price] = vendor.changes
  assert.equal(price.previous.day, "2026-03-10")
  assert.equal(price.previous.price, 4)
  assert.equal(price.current.day, "2026-03-20")
  assert.equal(price.current.price, 5)
  assert.equal(price.difference, 1)
  assert.deepEqual(
    price.current.sources.map((row) => [row.orderId, row.lineId]),
    [
      [latest.id, "22"],
      [latest.id, "23"],
    ],
  )
})

test("never compares across vendor, variant, unit, currency, product, or scope", () => {
  for (const change of [
    { partnerId: 5 },
    { productVariantId: 99 },
    { productUom: 5 },
    { currencyId: 2 },
    { productId: 2 },
    { organizationId: 9 },
    { companyId: 8 },
  ]) {
    const vendors = vendorPerformance({
      ...scope,
      orders: [order, { ...latest, ...change }],
      lines: [line, { ...subsequent, ...change }],
    })
    assert.deepEqual(
      vendors.flatMap((vendor) => vendor.changes),
      [],
    )
  }
})

test("unapproved, cancelled, masked and duplicate data do not establish price history", () => {
  for (const change of [
    { state: { tag: "Draft" } },
    { state: { tag: "Cancelled" } },
    { dateOrder: "2026-02-31" },
    { dateOrder: null },
    { currencyId: 7 },
  ]) {
    const [vendor] = vendorPerformance({ ...purchases, orders: [order, { ...latest, ...change }] })
    assert.equal(vendor.changes.length, 0)
  }
  for (const change of [
    { productVariantId: undefined },
    { displayType: "section" },
    { productUom: null },
    { priceUnit: undefined },
    { state: "Cancelled" },
    { partnerId: 2 },
  ]) {
    const [vendor] = vendorPerformance({ ...purchases, lines: [line, { ...subsequent, ...change }] })
    assert.equal(vendor.changes.length, 0)
  }
  assert.equal(vendorPerformance({ ...purchases, lines: [line, line, subsequent] })[0].changes.length, 0)
})

test("timing counts verified fully delivered lines, excluding open and unverified lines from the denominator", () => {
  const [vendor] = vendorPerformance({ ...purchases, receipts })
  assert.equal(vendor.lineCount, 2)
  assert.equal(vendor.deliveries.length, 1)
  assert.equal(vendor.deliveries[0].onTime, true)
  assert.equal(vendor.deliveries[0].lineId, "21")
  assert.equal(vendor.deliveries[0].receipts[0].id, "101")
  const [maskedPrice] = vendorPerformance({
    ...purchases,
    lines: [{ ...line, priceUnit: undefined }],
    receipts,
  })
  assert.equal(maskedPrice.deliveries.length, 1)
  for (const change of [
    { qtyReceived: 2 },
    { qtyReceived: 0 },
    { datePlanned: null },
    { datePlanned: "2026-02-31" },
  ]) {
    assert.equal(
      vendorPerformance({ ...purchases, lines: [{ ...line, ...change }], receipts })[0].deliveries.length,
      0,
    )
  }
})

test("a partial and backorder have one completion date and retain both stock receipt links", () => {
  const [vendor] = vendorPerformance({
    ...purchases,
    receipts: {
      moves: [
        { ...move, quantityDone: 3 },
        { ...move, id: 92, quantityDone: 1, pickingId: 102 },
      ],
      pickings: [{ ...picking, id: 102, dateDone: "2026-03-16T01:00:00Z" }, picking],
    },
  })
  assert.equal(vendor.deliveries.length, 1)
  const [delivery] = vendor.deliveries
  assert.equal(delivery.received, "2026-03-16")
  assert.equal(delivery.onTime, false)
  assert.deepEqual(
    delivery.receipts.map((row) => row.id),
    ["101", "102"],
  )
})

test("unmatched or ambiguous inventory evidence suppresses timing only", () => {
  for (const stock of [
    { ...receipts, moves: [move, move] },
    { ...receipts, pickings: [picking, picking] },
    ...[
      { companyId: 9 },
      { purchaseId: latest.id },
      { isReturn: true },
      { dateDone: undefined },
      { state: "cancel" },
      { pickingCode: "outgoing" },
    ].map((change) => ({ ...receipts, pickings: [{ ...picking, ...change }] })),
    ...[
      { productUom: 4 },
      { productVariantId: 2 },
      { productId: 0 },
      { scrapped: true },
      { isDone: false },
      { purchaseLineId: 700 },
      { quantityDone: 3 },
      { quantityDone: 5 },
    ].map((change) => ({ ...receipts, moves: [{ ...move, ...change }] })),
  ]) {
    const [vendor] = vendorPerformance({ ...purchases, receipts: stock })
    assert.equal(vendor.deliveries.length, 0)
    assert.equal(vendor.changes.length, 1)
  }
})
