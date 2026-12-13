import assert from "node:assert/strict"
import test from "node:test"

import { numberValue, optionalId, requiredId } from "./quant-values"

test("quant keys retain exact IDs, falsy values and first non-null alias precedence", () => {
  const row = { lotId: null, lot_id: 9007199254740993n, ownerId: 0, owner_id: 2 }
  assert.equal(optionalId(row, "lotId", "lot_id"), "9007199254740993")
  assert.equal(requiredId(row, "ownerId", "owner_id"), "0")
  assert.equal(optionalId(row, "packageId", "package_id"), undefined)
  assert.equal(requiredId(row, "companyId", "company_id"), "")
})

test("quant numbers retain finite values and fall back to zero", () => {
  assert.equal(numberValue({ qty: "-2.25" }, "quantity", "qty"), -2.25)
  for (const qty of [NaN, Infinity, "unknown", undefined, ""]) {
    assert.equal(numberValue({ qty }, "qty", "quantity"), 0)
  }
})
