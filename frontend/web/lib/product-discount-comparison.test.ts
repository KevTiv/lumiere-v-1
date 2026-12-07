import assert from "node:assert/strict"
import test from "node:test"
import { comparisonProductIds, parseDiscountComparison } from "./product-discount-comparison"

test("the comparison sends only distinct, exact selected product IDs", () => {
  const rows = [
    { id: 12, name: "Synthetic Product A", standardPrice: 21.51 },
    { id: 18_446_744_073_709_551_615n, name: "Synthetic Product B", standardPrice: 42.24 },
  ]
  assert.deepEqual(comparisonProductIds(rows), ["12", "18446744073709551615"])
  assert.equal(comparisonProductIds([{ id: 12 }, { id: "12" }]), null)
  assert.equal(comparisonProductIds([{ id: 12 }]), null)
  assert.equal(comparisonProductIds([{ id: 12 }, { id: Number.MAX_SAFE_INTEGER + 2 }]), null)
  assert.equal(comparisonProductIds([{ id: 12 }, { id: "18446744073709551616" }]), null)
})

test("the Assistant result is limited to a selected winner, a tie, or unavailable", () => {
  const selected = ["12", "18"]
  assert.deepEqual(parseDiscountComparison({ outcome: "winner", product: { id: "18", name: "Product B" } }, selected),
    { outcome: "winner", product: { id: "18", name: "Product B" } })
  assert.deepEqual(parseDiscountComparison({ outcome: "tie" }, selected), { outcome: "tie" })
  assert.throws(() => parseDiscountComparison({ outcome: "winner", product: { id: "13", name: "Another product" } }, selected))
})
