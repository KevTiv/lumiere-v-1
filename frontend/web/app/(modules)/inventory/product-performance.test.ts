import assert from "node:assert/strict"
import test from "node:test"
import { resolveHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { productPerformance } from "./product-performance"

const scope = { organizationId: 1n, companyId: 2n }
const order = {
  ...scope,
  id: 8n,
  currencyId: 15n,
  name: "SO8",
  state: { tag: "Sale" },
  dateOrder: BigInt(Date.UTC(2026, 11, 12)) * 1000n,
}
const line = {
  ...scope,
  id: 123n,
  orderId: 8n,
  currencyId: 15n,
  productId: 4n,
  productUom: 7n,
  productVariantId: null,
  displayType: null,
  isDownpayment: false,
  isExpense: false,
  productUomQty: 4,
  priceUnit: 100,
  priceSubtotal: 320,
  margin: 0,
}
const bounds = resolveHistoryPeriod("today", { now: new Date("2026-12-12T12:00:00Z") })

test("effective price uses discounted untaxed sales, keeps the dated line link and never estimates margin", () => {
  const { dated, totals, partial } = productPerformance(
    scope,
    "4",
    [order],
    [
      line,
      { ...line, id: 124n, productUomQty: 1, priceSubtotal: 90 },
      { ...line, id: 125n, productId: 7n },
      { ...line, id: 126n, isDownpayment: true },
      { ...line, id: 127n, isExpense: true },
    ],
    bounds,
  )
  assert.equal(partial, false)
  assert.deepEqual(totals, [{ currencyId: "15", uomId: "7", variantId: null, quantity: 5, subtotal: 410 }])
  assert.equal(dated.length, 2)
  assert.deepEqual(dated[1], {
    date: "2026-12-12",
    reference: "SO8",
    id: "123",
    orderId: "8",
    currencyId: "15",
    uomId: "7",
    variantId: null,
    quantity: 4,
    subtotal: 320,
  })
})

test("only confirmed lines within the selected company's period contribute", () => {
  for (const override of [
    { state: "Draft" },
    { state: "ToApprove" },
    { state: "Cancel" },
    { state: { cancelled: [] } },
    { state: { to_approve: [] } },
    { dateOrder: "2026-12-13" },
    { dateOrder: "2026-12-11" },
  ]) {
    const result = productPerformance(scope, "4", [{ ...order, ...override }], [line], bounds)
    assert.deepEqual(result, { dated: [], totals: [], partial: false })
  }
  const result = productPerformance(
    scope,
    "4",
    [order],
    [
      { ...line, companyId: 19n },
      { ...line, organizationId: 2n },
    ],
    bounds,
  )
  assert.deepEqual(result, { dated: [], totals: [], partial: false })
})

test("omits aggregates for masked or ambiguous line attributes and unverified orders", () => {
  for (const override of [
    { id: line.id },
    { currencyId: 2n },
    { productVariantId: undefined },
    { productUomQty: 0 },
    { priceSubtotal: undefined },
  ]) {
    const result = productPerformance(scope, "4", [order], [line, { ...line, id: 124n, ...override }], bounds)
    assert.equal(result.partial, true)
    assert.equal(result.dated.length, 1)
    assert.deepEqual(result.totals, [])
  }
  for (const orders of [[order, order], [{ ...order, companyId: 8n }], [{ ...order, dateOrder: null }]]) {
    assert.deepEqual(productPerformance(scope, "4", orders, [line], bounds), {
      dated: [],
      totals: [],
      partial: true,
    })
  }
})

test("keeps currencies, units and product variants separate", () => {
  const result = productPerformance(
    scope,
    "4",
    [order, { ...order, id: 9n, currencyId: 12n, state: "Done" }],
    [
      line,
      { ...line, id: 124n, orderId: 9n, currencyId: 12n },
      { ...line, id: 125n, productUom: 3n },
      { ...line, id: 126n, productVariantId: 11n },
    ],
    bounds,
  )
  assert.equal(result.totals.length, 4)
  assert.ok(result.totals.every(({ quantity }) => quantity === 4))
})

test("product history counts confirmed wire states but withholds totals for uncertain confirmations", () => {
  for (const state of [{ sale: [] }, { tag: "Done" }]) {
    const result = productPerformance(scope, "4", [{ ...order, state }], [line], bounds)
    assert.equal(result.totals.length, 1)
    assert.equal(result.partial, false)
  }
  for (const state of ["S-ale", "Vendu", { tag: "Done", Draft: [] }, { sale: [1] }, null]) {
    assert.deepEqual(productPerformance(scope, "4", [{ ...order, state }], [line], bounds), {
      dated: [], totals: [], partial: true,
    })
  }
})
