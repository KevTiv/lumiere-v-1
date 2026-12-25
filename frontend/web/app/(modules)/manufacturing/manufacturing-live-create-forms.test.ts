import assert from "node:assert/strict"
import test from "node:test"

import type { FormConfig, ModuleTab } from "@lumiere/ui"
import { bomComponentOptions, withManufacturingLiveCreateForm } from "./manufacturing-live-create-forms"

const form = (id: string) => ({ id, title: id, sections: [] }) as FormConfig
const forms = {
  orders: form("live-manufacturing-order"),
  boms: form("live-bom"),
  workcenters: form("live-workcenter"),
}

test("manufacturing order tabs receive the live selector form", () => {
  const staticForm = form("static-empty-order")
  const tab = { id: "orders", label: "Orders", type: "entity", createForm: staticForm } as ModuleTab

  const decorated = withManufacturingLiveCreateForm(tab, forms)

  assert.equal(decorated.createForm, forms.orders)
})

test("the live form decorator covers each configured create tab only", () => {
  assert.equal(withManufacturingLiveCreateForm({ id: "boms" } as ModuleTab, forms).createForm, forms.boms)
  assert.equal(withManufacturingLiveCreateForm({ id: "workcenters" } as ModuleTab, forms).createForm, forms.workcenters)
  const quality = { id: "quality" } as ModuleTab
  assert.equal(withManufacturingLiveCreateForm(quality, forms), quality)
})

test("BOM options keep catalog order and reject every ambiguous product before checking units", () => {
  const products = [
    { id: 8n, name: "First", uomId: { some: "9007199254740993" } },
    { id: 3, name: "Ambiguous", uomId: 1n },
    { id: "3", name: "No unit" },
    { id: 2n, name: "Second", uomId: "7" },
    { id: 3n, name: "Still ambiguous", uomId: 5n },
    { id: "4", name: "Missing unit" },
    { id: "5", name: "Zero", uomId: 0n },
    { id: "6", name: "Invalid", uomId: "18446744073709551616" },
    { id: 7n, name: "Missing unit duplicate" },
    { id: 7, name: "Valid unit duplicate", uomId: 9n },
  ]
  assert.deepEqual(bomComponentOptions(products), [
    { id: "8", label: "First", uomId: "9007199254740993" },
    { id: "2", label: "Second", uomId: "7" },
  ])
})

test("BOM options rebuild from each catalog snapshot with linear ID reads", () => {
  let reads = 0
  const products = Array.from({ length: 10_000 }, (_, i) => ({
    get id() {
      reads++
      return BigInt(i + 1)
    },
    name: String(i),
    uomId: 1n,
  }))
  const options = bomComponentOptions(products)
  assert.equal(options.length, products.length)
  assert.ok(reads <= 2 * products.length)
  assert.deepEqual(bomComponentOptions([]), [])
  assert.deepEqual(bomComponentOptions([products[0]!, products[0]!]), [])
  assert.deepEqual(bomComponentOptions(products.slice(0, 1)), options.slice(0, 1))
})
