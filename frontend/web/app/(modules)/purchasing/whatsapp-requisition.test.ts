import assert from "node:assert/strict"
import test from "node:test"
import { newPurchaseRequisitionForm } from "@lumiere/ui/lib/purchasing-form-configs"
import { createdStockId, type StockDraft } from "../inventory/whatsapp-stock"
import { requisitionReportForm, requisitionReportValues } from "./whatsapp-requisition"

const draft: StockDraft = {
  reference: "WA-22-" + "a".repeat(32),
  item: {
    id: "22", organizationId: "7", companyId: "2", actorId: "ab".repeat(32),
    status: "approved", revision: 3, source: "Managers", timestamp: "", sender: "sender",
    text: "raw chat", occurrence: 1, attachment: null, importedBy: "", importedAt: "", reviewedBy: null,
    appliedId: null, reason: "", proposal: {
      module: "purchasing", title: "Restock rice", date: "2030-01-03", time: "", amount: "300",
      currency: "USD", quantity: "12.50", item: "Rice", store: "Central", contactId: "9", reference: "Order #42", notes: "Urgent",
    },
  },
}
const base = newPurchaseRequisitionForm(((key: string) => key) as Parameters<typeof newPurchaseRequisitionForm>[0])
for (const field of base.sections.flatMap(section => section.fields)) {
  if (field.type === "select") field.options = [{ value: "9", label: "Rice" }]
}

test("a purchase request keeps approved context without trusting the sender as a vendor or matching names", () => {
  const form = requisitionReportForm(base, draft)
  const fields = form.sections.flatMap(section => section.fields)
  const defaults = Object.fromEntries(fields.map(row => [row.name, row.defaultValue]))
  assert.equal(defaults.origin, draft.reference)
  assert.equal(defaults.quantity, 12.5)
  assert.equal(defaults.orderingDate, draft.item.proposal.date)
  assert.match(String(defaults.description), /Urgent/)
  assert.doesNotMatch(JSON.stringify(defaults), /raw chat|sender|USD|300/)
  for (const field of ["vendorId", "departmentId", "productId", "uomId"]) assert.equal(defaults[field], undefined)
})

test("requisition creation checks live selections, positive quantity and the unique company-scoped reference", () => {
  const values = { productId: "9", uomId: "9", quantity: "12.50", origin: "forged" }
  assert.deepEqual(requisitionReportValues(base, draft, values), { ...values, quantity: 12.5, origin: draft.reference })
  for (const patch of [{ productId: "1" }, { uomId: "" }, { vendorId: "2" }, { quantity: "0" }]) {
    assert.equal(requisitionReportValues(base, draft, { ...values, ...patch }), undefined)
  }
  const row = { id: 12n, organizationId: 7n, companyId: 2n, origin: draft.reference }
  assert.equal(createdStockId(draft, [row]), 12n)
  assert.equal(createdStockId(draft, [{ ...row, companyId: 4n }]), undefined)
  assert.equal(createdStockId(draft, [{ ...row, origin: draft.reference + "x" }]), undefined)
})
