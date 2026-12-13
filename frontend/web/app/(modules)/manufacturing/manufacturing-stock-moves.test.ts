import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { materialStockPreview, productionDemand } from "./manufacturing-material-stock"
import { readManufacturingStockMoves } from "./manufacturing-stock-moves"

const order = {
  id: 22n,
  organizationId: 2n,
  companyId: 4097n,
  moveRawIds: ["9007199254740997"],
  moveFinishedIds: [9n],
  moveRawCount: 1,
  moveFinishedCount: 1,
}
const material = { id: 9007199254740997n, organizationId: 2n, companyId: 4097n, productionId: 22n }
const output = { ...material, id: 9n }

describe("readManufacturingStockMoves", () => {
  it("uses only the order's own material and output IDs without narrowing large IDs", () => {
    const extra = { ...material, id: 88n }
    assert.deepEqual(readManufacturingStockMoves(order, [output, extra, material], 2n, 4097n), {
      status: "ready",
      rows: [
        { id: "9007199254740997", kind: "material", move: material },
        { id: "9", kind: "output", move: output },
      ],
    })
  })

  it("treats a new order with no recorded moves as a genuine empty read", () => {
    const draft = { ...order, moveRawIds: [], moveFinishedIds: [], moveRawCount: 0, moveFinishedCount: 0 }
    assert.deepEqual(readManufacturingStockMoves(draft, [], 2n, 4097n), { status: "ready", rows: [] })
  })

  it("rejects absent, duplicate, or foreign moves without returning a partial list", () => {
    const foreign = { ...material, companyId: 4098n }
    assert.deepEqual(readManufacturingStockMoves(order, [foreign, output], 2n, 4097n), { status: "unavailable" })
    assert.deepEqual(readManufacturingStockMoves(order, [material, material, output], 2n, 4097n), { status: "unavailable" })
    assert.deepEqual(readManufacturingStockMoves(order, [material, output], 3n, 4097n), { status: "unavailable" })
  })

  it("requires the recorded counts to agree with the move references", () => {
    assert.deepEqual(
      readManufacturingStockMoves({ ...order, moveFinishedCount: 0 }, [material, output], 2n, 4097n),
      { status: "unavailable" },
    )
  })
})

describe("materialStockPreview", () => {
  const scope = { organizationId: "2", companyId: "4097" }
  const plan = {
    ...scope, id: "22", bomId: "100", productId: "12", productUomId: "7", productQty: 4,
    locationSrcId: "77", moveRawIds: [], moveRawCount: 0,
  }
  const bom = { ...scope, id: "100", productId: "12", productUomId: "7", productQty: 2, bomLineIds: ["101", "102"] }
  const line = { ...scope, id: "101", bomId: "100", productId: "13", productUomId: "5", productQty: 2 }
  const product = { id: "13", organizationId: "2", name: "Feed", uomId: "5", tracking: "none", active: true }
  const quant = {
    ...scope, id: "9007199254740997", productId: "13", locationId: "77", quantity: 20,
    availableQuantity: 4, isOutdated: false, productVariantId: null, lotId: null, ownerId: null, packageId: null,
  }
  const sources = {
    boms: [bom], lines: [line, { ...line, id: "102", productQty: 1 }], products: [product], quants: [quant],
  }
  it("pools demand without allocating the same available stock to multiple orders", () => {
    const open = { ...plan, state: { tag: "Confirmed" } }
    const orders = [
      open, { ...open, id: "9007199254740997", state: "Planned" },
      { ...open, id: "23", companyId: "4098" }, { ...open, id: "24", state: "Cancelled" },
      { ...open, id: "25", state: "Done" }, { ...open, id: "26", moveRawIds: ["123"], moveRawCount: 1 },
      { ...open, id: "27", locationSrcId: "78" }, { ...open, id: "28", productQty: undefined },
    ]
    const result = productionDemand(orders, { ...sources, quants: [{ ...quant, availableQuantity: 9 }] }, 2n, 4097n)
    assert.deepEqual(result?.rows[0]?.orderIds, ["22", "9007199254740997"])
    assert.equal(result?.rows[0]?.required, 12)
    assert.equal(result?.rows[0]?.stock?.shortage, 3)
    assert.equal(result?.rows[1]?.stock, null)
    assert.deepEqual(result?.unverified, ["28"])
    assert.equal(productionDemand([open, open], sources, 2n, 4097n), null)
  })

  it("does not claim coverage for mixed units, stale inventory or duplicate BOMs", () => {
    const open = { ...plan, state: "Confirmed" }
    for (const changes of [{ boms: [bom, bom] }, { products: [{ ...product, uomId: "1" }] }]) {
      const result = productionDemand([open], { ...sources, ...changes }, 2n, 4097n)
      assert.deepEqual(result, { rows: [], unverified: ["22"] })
    }
    assert.equal(productionDemand([open], { ...sources, quants: [{ ...quant, isOutdated: true }] }, 2n, 4097n)?.rows[0]?.stock, null)
  })

  it("does not report a shortage against components already held by this order", () => {
    assert.equal(materialStockPreview({ ...plan, reservationState: "reserved" }, sources, 2n, 4097n), null)
  })
  it("scales all owned lines, aggregates duplicate components and subtracts available stock at the exact source", () => {
    const quants = [
      { ...quant, companyId: "4098" }, { ...quant, locationId: "78" },
      { ...quant, lotId: "9" }, { ...quant, ownerId: "4" }, { ...quant, packageId: "6" }, quant,
    ]
    assert.deepEqual(materialStockPreview(plan, { ...sources, quants }, 2n, 4097n), [{
      productId: "13", product: "Feed", uomId: "5", required: 6,
      stock: { id: "9007199254740997", available: 4, shortage: 2 },
    }])
    const inStock = materialStockPreview(plan, { ...sources, quants: [{ ...quant, availableQuantity: 20 }] }, 2n, 4097n)
    assert.equal(inStock?.[0]?.stock?.shortage, 0)
    const empty = materialStockPreview(plan, { ...sources, quants: [{ ...quant, availableQuantity: 0 }] }, 2n, 4097n)
    assert.equal(empty?.[0]?.stock?.shortage, 6)
  })
  it("never turns missing, ambiguous, stale or masked stock into a numeric shortage", () => {
    for (const quants of [
      [], [quant, quant], [{ ...quant, organizationId: "3" }], [{ ...quant, companyId: "4098" }],
      [{ ...quant, isOutdated: true }], [{ ...quant, isOutdated: undefined }], [{ ...quant, ownerId: undefined }],
      [{ ...quant, productVariantId: undefined }], [{ ...quant, productVariantId: "99" }],
      [{ ...quant, availableQuantity: undefined }], [{ ...quant, availableQuantity: NaN }],
      [{ ...quant, availableQuantity: 30 }], [{ ...quant, quantity: -1 }],
    ]) {
      assert.equal(materialStockPreview(plan, { ...sources, quants }, 2n, 4097n)?.[0]?.stock, null)
    }
  })
  it("rejects incomplete BOM ownership, incompatible units, lot tracking and previous consumption", () => {
    for (const change of [
      { boms: [{ ...bom, productQty: 0 }] }, { boms: [{ ...bom, productUomId: "8" }] },
      { boms: [{ ...bom, bomLineIds: undefined }] }, { boms: [{ ...bom, companyId: "4098" }] },
      { lines: [line] }, { lines: [line, line] }, { lines: [...sources.lines, { ...line, id: "103" }] },
      { products: [{ ...product, uomId: "6" }] }, { products: [{ ...product, tracking: "lot" }] },
      { products: [{ ...product, active: false }] }, { products: [] },
    ]) {
      assert.equal(materialStockPreview(plan, { ...sources, ...change }, 2n, 4097n), null)
    }
    assert.equal(materialStockPreview({ ...plan, moveRawCount: 1 }, sources, 2n, 4097n), null)
    assert.equal(materialStockPreview({ ...plan, moveRawIds: ["4"] }, sources, 2n, 4097n), null)
    assert.equal(materialStockPreview(plan, sources, 3n, 4097n), null)
  })
})
