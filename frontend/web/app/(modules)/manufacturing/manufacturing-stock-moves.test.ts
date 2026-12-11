import assert from "node:assert/strict"
import { describe, it } from "node:test"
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
