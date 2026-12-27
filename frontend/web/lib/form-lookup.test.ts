import { companyCustomerDestination, usableQuotationPricelists } from "./first-sale-readiness"
import assert from "node:assert/strict"
import test from "node:test"

import {
  accountJournalRowsToSelectOptions,
  contactRowsToAccountingPartnerSelectOptions,
  expenseSheetRowsToDraftSelectOptions,
  locationOptionsFromQuantsAndTransfers,
  paymentJournalRowsToSelectOptions,
  pickingTypeOptionsFromTransfers,
  purchaseOrderLineRowsToEditOptions,
  purchaseOrderLineRowsToReceiveOptions,
  purchaseOrderRowsToSelectOptions,
  taxRowsToSelectOptions,
} from "./form-lookup"
import { idListTokens, parseU64IdList } from "./id-list"

test("payment journal options include only reducer-compatible journal types", () => {
  const options = paymentJournalRowsToSelectOptions([
    { id: 1n, code: "SAL", name: "Sales", type: { tag: "Sale" } },
    { id: 2n, code: "BNK", name: "Bank", type: { bank: [] } },
    { id: 3n, code: "CSH", name: "Cash", type_: "Cash" },
    { id: 4n, code: "CHK", name: "Check", type: { tag: "Check" } },
    { id: 5n, code: "GEN", name: "General", type: { general: [] } },
  ])

  assert.deepEqual(options, [
    { value: "2", label: "BNK — Bank" },
    { value: "3", label: "CSH — Cash" },
    { value: "4", label: "CHK — Check" },
  ])
})

test("journal options tolerate omitted projection fields", () => {
  assert.deepEqual(
    accountJournalRowsToSelectOptions([
      { id: 1n },
      { id: 2n, code: "BNK" },
      { id: 3n, name: "Cash" },
    ]),
    [
      { value: "1", label: "1" },
      { value: "2", label: "BNK" },
      { value: "3", label: "Cash" },
    ],
  )
  assert.deepEqual(paymentJournalRowsToSelectOptions([{ id: 1n }]), [])
})

test("accounting payment partner options include customers and suppliers", () => {
  assert.deepEqual(
    contactRowsToAccountingPartnerSelectOptions([
      { id: 1n, displayName: "Customer", isCustomer: true },
      { id: 2n, displayName: "Supplier", isVendor: true },
    ]),
    [
      { value: "1", label: "Customer" },
      { value: "2", label: "Supplier" },
    ],
  )
})

test("tax options keep active taxes for the requested side or scope None", () => {
  const rows = [
    { id: 1n, name: "VAT 18%", active: true, typeTaxUse: { tag: "Sale" } },
    { id: 2n, name: "Input VAT", active: true, typeTaxUse: { tag: "Purchase" } },
    { id: 3n, name: "Exempt", active: true, type_tax_use: "None" },
    { id: 4n, name: "Old VAT", active: false, typeTaxUse: { tag: "Sale" } },
  ]
  assert.deepEqual(taxRowsToSelectOptions(rows, "Sale"), [
    { value: "1", label: "VAT 18%" },
    { value: "3", label: "Exempt" },
  ])
  assert.deepEqual(taxRowsToSelectOptions(rows, "Purchase").map((option) => option.value), ["2", "3"])
})

test("id lists accept picked arrays and the older comma-separated text alike", () => {
  assert.deepEqual(parseU64IdList(["1", "4", "7"]), [1n, 4n, 7n])
  assert.deepEqual(parseU64IdList("1, 4 7;9"), [1n, 4n, 7n, 9n])
  assert.deepEqual(parseU64IdList(""), [])
  assert.deepEqual(parseU64IdList(undefined), [])
  assert.deepEqual(idListTokens([" 2 ", ""]), ["2"])
  assert.throws(() => parseU64IdList("1, x"))
})

test("quotation price lists require an active currency and exact selected company or shared ownership", () => {
  const row = { id: "1", companyId: "7", organizationId: "4", isActive: true, currencyId: "2" }
  const cases = [
    row,
    { ...row, id: "2", companyId: null },
    { ...row, id: "3", companyId: "8" },
    { ...row, id: "4", organizationId: "5" },
    { ...row, id: "5", isActive: false },
    { ...row, id: "6", currencyId: "3" },
    { ...row, id: "7", currencyId: "0" },
    { id: "8", organizationId: "4", isActive: true, currencyId: "2" },
  ]
  assert.deepEqual(usableQuotationPricelists(cases, [{ id: "2" }, { id: "3", isActive: false }], 4n, 7n).map(({ id }) => id), ["1", "2"])
  assert.deepEqual(usableQuotationPricelists(cases, [], 4n, 7n), [])
})

test("delivery guidance accepts only active customer destinations in the order's company", () => {
  const destination = { id: "1", companyId: "7", organizationId: "4", active: true, usage: "customer" }
  assert.equal(companyCustomerDestination([], 4n, 7n), "not-listed")
  assert.equal(companyCustomerDestination([destination], 4n, 7n), "present")
  assert.equal(companyCustomerDestination([{ ...destination, active: false }], 4n, 7n), "not-listed")
  assert.equal(companyCustomerDestination([{ ...destination, usage: "internal" }], 4n, 7n), "not-listed")
  assert.equal(companyCustomerDestination([{ ...destination, companyId: "8" }], 4n, 7n), "not-listed")
  assert.equal(companyCustomerDestination([{ ...destination, companyId: undefined }], 4n, 7n), "unknown")
})

test("purchase and expense lookups admit only canonical drafts and open purchase lines", () => {
  const rows = [
    { id: 1, state: { draft: [] }, productQty: 3 },
    { id: 2, state: { tag: "Draft", payload: true }, productQty: 5 },
    { id: 3, state: "Brouillon", productQty: 4 },
    { id: 4, state: "Confirmed", product_qty: 4 },
    { id: 5, state: "Cancelled", productQty: 7 },
  ]
  const ids = (options: { value: string }[]) => options.map(({ value }) => value)
  assert.deepEqual(ids(expenseSheetRowsToDraftSelectOptions(rows)), ["1"])
  assert.deepEqual(ids(purchaseOrderRowsToSelectOptions(rows, { draftOnly: true })), ["1"])
  assert.deepEqual(ids(purchaseOrderLineRowsToEditOptions(rows)), ["1"])
  assert.deepEqual(ids(purchaseOrderLineRowsToReceiveOptions(rows)), ["1", "4"])
})

test("picking type options offer fixed standard operations for new companies and never raw Type N labels", () => {
  assert.deepEqual(pickingTypeOptionsFromTransfers([]), [
    { value: "1", label: "Receipt" },
    { value: "2", label: "Delivery" },
    { value: "3", label: "Internal Transfer" },
  ])

  const fromSingleStepWarehouse = pickingTypeOptionsFromTransfers([], [
    { id: 1n, name: "Main", active: true, inTypeId: 1n, outTypeId: 1n, intTypeId: 1n },
  ])
  assert.deepEqual(fromSingleStepWarehouse, [
    { value: "1", label: "Receipt" },
    { value: "2", label: "Delivery" },
    { value: "3", label: "Internal Transfer" },
  ])

  const fromDistinctWarehouse = pickingTypeOptionsFromTransfers([], [
    { id: 1n, name: "Main", active: true, inTypeId: 10n, outTypeId: 11n, intTypeId: 12n },
  ])
  assert.deepEqual(fromDistinctWarehouse, [
    { value: "10", label: "Receipt" },
    { value: "11", label: "Delivery" },
    { value: "12", label: "Internal Transfer" },
  ])

  const fromTransfers = pickingTypeOptionsFromTransfers([
    { pickingTypeId: 3n },
    { pickingTypeId: 25n, pickingCode: "outgoing" },
  ])
  assert.ok(fromTransfers.every((option) => !/^Type \d+$/i.test(option.label)))
  assert.equal(fromTransfers.find((o) => o.value === "3")?.label, "Internal Transfer")
  assert.equal(fromTransfers.find((o) => o.value === "25")?.label, "Delivery")
})

test("location options resolve real location names instead of Location N fallbacks", () => {
  const options = locationOptionsFromQuantsAndTransfers(
    [{ locationId: 12n }],
    [{ locationId: 12n, locationDestId: 14n, locationDestIdName: "Customers" }],
    [
      { id: 12n, name: "Stock", completeName: "WH/Stock", active: true },
      { id: 13n, name: "Input", completeName: "WH/Input", active: true },
      { id: 15n, name: "Archived", active: false },
    ],
  )
  assert.deepEqual(options, [
    { value: "12", label: "WH/Stock" },
    { value: "13", label: "WH/Input" },
    { value: "14", label: "Customers" },
  ])
  assert.ok(options.every((option) => !/^Loc(ation)?\s+\d+/i.test(option.label)))
})
