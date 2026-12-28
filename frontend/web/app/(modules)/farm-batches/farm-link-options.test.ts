import assert from "node:assert/strict"
import test from "node:test"
import { costLineOptions, costReportOptions, lotOptions, orderOptions, suggestedReference, usedValues } from "./farm-link-options"

const products = new Map([["5", "Dressed chicken"], ["6", "Live chicken"]])
const ids = (options: { value: string }[]) => options.map(({ value }) => value).sort()

test("orders follow the form's purpose, company and resumed run", () => {
  const order = { companyId: 1n, productId: 5n, productQty: 40, origin: null }
  const orders = [
    { ...order, id: 1n, state: { tag: "Draft" } }, { ...order, id: 2n, state: { tag: "Done" } },
    { ...order, id: 3n, state: { tag: "Progress" } }, { ...order, id: 4n, companyId: 2n, state: { tag: "Draft" } },
  ]
  assert.deepEqual(ids(orderOptions(orders, "1", true, products, "en")), ["1"])
  assert.deepEqual(ids(orderOptions(orders, "1", false, products, "en")), ["2"])
  assert.deepEqual(ids(orderOptions(orders, "1", true, products, "en", "3")), ["1", "3"])
  assert.equal(orderOptions(orders, "1", true, products, "en")[0]!.label, "Dressed chicken · 40 (#1)")
})

test("lots split between the order's product and everything else", () => {
  const lots = [{ id: 1n, companyId: 1n, productId: 5n, name: "OUT" }, { id: 2n, companyId: 1n, productId: 6n, name: "LIVE" }]
  assert.deepEqual(ids(lotOptions(lots, "1", "output", "5", products)), ["1"])
  assert.deepEqual(ids(lotOptions(lots, "1", "live", "5", products)), ["2"])
  assert.deepEqual(ids(lotOptions(lots, "1", "live", undefined, products)), ["1", "2"])
})

test("cost lines are posted, nonzero, non-tax expenses of the chosen kind", () => {
  const moves = [
    { id: 1n, name: "BILL/1", moveType: { tag: "InInvoice" }, state: { tag: "Posted" } },
    { id: 2n, name: "BILL/2", moveType: { tag: "InInvoice" }, state: { tag: "Draft" } },
    { id: 3n, name: "Power", moveType: { tag: "Entry" }, state: { tag: "Posted" } },
  ]
  const line = { companyId: 1n, moveId: 1n, name: "Feed", balance: 10, accountInternalGroup: "Expense", groupTaxId: null, taxLineId: null }
  const lines = [
    { ...line, id: 1n }, { ...line, id: 2n, moveId: 2n }, { ...line, id: 3n, moveId: 3n }, { ...line, id: 4n, balance: 0 },
    { ...line, id: 5n, taxLineId: 9n }, { ...line, id: 6n, accountInternalGroup: "Liability" }, { ...line, id: 7n, companyId: 2n },
  ]
  const pick = (kind: "vendor_bill" | "journal" | "expense_report", move?: string) => ids(costLineOptions(lines, moves, "1", kind, move, "en"))
  assert.deepEqual(pick("vendor_bill"), ["1"])
  assert.deepEqual(pick("journal"), ["3"])
  assert.deepEqual(pick("expense_report"), [])
  assert.deepEqual(pick("expense_report", "3"), ["3"])
  assert.deepEqual(ids(costReportOptions([
    { id: 1n, companyId: 1n, name: "Trip", state: { tag: "Posted" }, accountMoveId: 3n },
    { id: 2n, companyId: 1n, name: "Open", state: { tag: "Draft" }, accountMoveId: null },
  ], "1")), ["1"])
})

test("suggestions reuse earlier values and avoid a taken reference", () => {
  assert.deepEqual(usedValues(["House A", " house a ", null, "House B"]), ["House A", "House B"])
  assert.equal(suggestedReference("B", "2026-12-28", []), "B-20261228")
  assert.equal(suggestedReference("B", "2026-12-28", ["b-20261228", "B-20261228-2"]), "B-20261228-3")
})
