import assert from "node:assert/strict"
import test from "node:test"
import { newInventoryAdjustmentForm } from "@lumiere/ui/lib/inventory-form-configs"
import type { HistoryItem } from "../messages/whatsapp-history-types"
import { acceptsStockReport, createdStockId, saveStockDraft, stockQuantity, stockReference, type StockScope } from "./whatsapp-stock"
import { adjustmentReportForm, adjustmentReportParams } from "./whatsapp-adjustment"

const actor = "ab".repeat(32)
const item: HistoryItem = {
  organizationId: "7", companyId: "2", actorId: actor, id: "77", status: "approved", revision: 3,
  source: "Managers", timestamp: "archive date", sender: "untrusted", text: "private raw chat", occurrence: 1,
  reviewedBy: actor, appliedId: null, importedAt: "", importedBy: actor, reason: "", attachment: null,
  proposal: {
    module: "inventory", title: "East stock take", item: "Rice", quantity: "0", store: "East",
    date: "2030-01-03", time: "", amount: "", currency: "", contactId: "21", reference: "T5", notes: "Counted",
  },
}
const scope: StockScope = { organizationId: 7n, companyId: 2n, actor, module: "inventory" }
const draft = { item, reference: stockReference(item) }
const refs = {
  products: [{ id: 21n, organizationId: 7n, uomId: 9401234567890123456n, active: true }],
  locations: [{ id: 3n, organizationId: 7n, companyId: 2n, name: "East", usage: "internal" },
    { id: 4n, organizationId: 7n, companyId: 9n, name: "East", usage: "internal" }],
  reasons: [{ id: 8n, organizationId: 7n, isActive: true, code: "COUNT" },
    { id: 9n, organizationId: 7n, isActive: false, code: "OLD" }],
}
const fields = { productId: "21", locationId: "3", reasonId: "8", inventoryQuantity: "0", name: "Count" }

test("only currently approved reports for this company, organization, actor and module are usable", () => {
  assert.equal(acceptsStockReport(item, scope), true)
  assert.match(draft.reference, /^WA-77-[a-f0-9]{32}$/)
  assert.notEqual(stockReference(item), draft.reference)
  for (const patch of [{ companyId: 3n }, { organizationId: 6n }, { actor: "cd".repeat(32) }, { module: "purchasing" as const }]) {
    assert.equal(acceptsStockReport(item, { ...scope, ...patch }), false)
  }
  assert.equal(acceptsStockReport({ ...item, status: "pending" }, scope), false)
  assert.equal(acceptsStockReport({ ...item, appliedId: "4" }, scope), false)
})

test("stock draft uses only approved fields and leaves every relation to the reviewer", () => {
  const base = newInventoryAdjustmentForm(((key: string) => key) as Parameters<typeof newInventoryAdjustmentForm>[0])
  const form = adjustmentReportForm(base, draft, refs, "Reason")
  const rows = form.sections.flatMap(section => section.fields)
  const field = (name: string) => rows.find(row => row.name === name)
  assert.equal(field("name")?.defaultValue, item.proposal.title)
  assert.equal(field("date")?.defaultValue, item.proposal.date)
  assert.equal(field("inventoryQuantity")?.defaultValue, 0)
  assert.equal(field("countQty"), undefined)
  assert.equal(field("bookQuantity"), undefined)
  assert.equal(field("reasonId")?.required, true)
  for (const name of ["locationId", "productId", "reasonId"]) assert.equal(field(name)?.defaultValue, undefined)
  assert.doesNotMatch(JSON.stringify(rows), /untrusted|private raw chat|OLD/)
  assert.match(String(field("reasonNotes")?.defaultValue), /Rice/)
  for (const value of ["", null, undefined, "1e10", "-1", "Infinity", "0.1234567890123456789"]) {
    assert.equal(stockQuantity(value, true), undefined)
  }
})

test("stock adjustment uses one confirmed count, stock unit and a current reason and location", () => {
  const params = adjustmentReportParams(fields, draft, refs)
  assert.equal(params?.quantityAfter, 0)
  assert.equal(params?.uomId, 9401234567890123456n)
  assert.equal(params?.name, "Count " + draft.reference)
  assert.equal(params?.reasonId, 8n)
  for (const patch of [{ locationId: "4" }, { reasonId: "9" }, { productId: "22" }, { inventoryQuantity: "" }]) {
    assert.equal(adjustmentReportParams({ ...fields, ...patch }, draft, refs), undefined)
  }
  assert.equal(adjustmentReportParams(fields, draft, { ...refs, products: [{ ...refs.products[0]!, tracking: "lot" }] }), undefined)
})

test("receipt needs an exact unique fresh result, and failed linking never repeats a committed create", async () => {
  const row = { id: "9007199254740993", organizationId: 7n, name: "Count " + draft.reference }
  assert.equal(createdStockId(draft, [row]), 9007199254740993n)
  assert.equal(createdStockId(draft, [row, { ...row, id: "99" }]), undefined)
  assert.equal(createdStockId(draft, [{ ...row, organizationId: 8n }]), undefined)
  assert.equal(createdStockId(draft, [{ ...row, name: row.name + "x" }]), undefined)
  const calls: string[] = []
  const ops = {
    assertCurrent() {},
    async verify() { calls.push("verify") },
    async create() { calls.push("save") },
    async refresh() { calls.push("read"); return { isSuccess: true, data: [row] } },
    async link(_report: HistoryItem, id: bigint) { calls.push(String(id)); throw new Error("offline") },
  }
  assert.equal(await saveStockDraft(draft, ops), false)
  assert.deepEqual(calls, ["verify", "save", "read", row.id])
  calls.length = 0
  await assert.rejects(saveStockDraft(draft, { ...ops, async verify() { throw new Error("expired") } }), /expired/)
  assert.deepEqual(calls, [])
  let current = true
  await assert.rejects(saveStockDraft(draft, {
    ...ops, async verify() { current = false }, assertCurrent() { if (!current) throw new Error("company changed") },
  }), /company changed/)
  assert.deepEqual(calls, [])
})
