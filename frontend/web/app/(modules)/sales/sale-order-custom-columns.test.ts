import assert from "node:assert/strict"
import { test } from "node:test"
import type { SaleOrderCustomFields } from "@/lib/sale-order-custom-fields"
import { companySaleOrderIds, orderCustomColumns, orderCustomPivotGroups, rowsWithOrderCustomFields } from "./sale-order-custom-columns"

const fields: SaleOrderCustomFields["fields"] = [
  {
    key: "custom:sales_channel",
    label: "Sales channel",
    type: "Select",
    showInList: true,
    options: [{ value: "market", label: "Market" }, { value: "wholesale", label: "Wholesale" }],
  },
  { key: "custom:weight", label: "Weight", type: "Number", showInList: false, options: [] },
]

test("adds configurable Sales columns and filters using the same stable keys as their values", () => {
  const config = orderCustomColumns({
    mode: "table",
    columns: [{ key: "reference", label: "Order" }],
  }, fields)

  assert.deepEqual(config.columns.map(({ key, sortable, defaultHidden }) => ({ key, sortable, defaultHidden })), [
    { key: "reference", sortable: undefined, defaultHidden: undefined },
    { key: "metadata:custom:sales_channel", sortable: true, defaultHidden: false },
    { key: "metadata:custom:weight", sortable: true, defaultHidden: true },
  ])
  assert.equal(config.columns[1]?.render?.("wholesale", {}), "Wholesale")
  assert.equal(config.columns[2]?.type, "number")
  assert.deepEqual(orderCustomPivotGroups(fields), ["metadata:custom:sales_channel"])
  assert.deepEqual(config.filters?.map(({ key, options }) => ({ key, options })), [
    { key: "metadata:custom:sales_channel", options: fields[0]?.options },
  ])
})

test("projects exact active-company orders without leaking unapproved fields or coercing zero", () => {
  const orderId = "9007199254740993"
  const active = { id: orderId, companyId: "7", metadata: '{"custom:sales_channel":"old"}' }
  const other = { id: orderId, companyId: 8 }
  const missingCompany = { id: "14" }
  const rows = [active, other, missingCompany]

  assert.deepEqual(companySaleOrderIds(rows, "7"), [orderId])
  const result = rowsWithOrderCustomFields(rows, "7", {
    fields,
    values: [
      { recordId: orderId, key: "custom:sales_channel", value: "wholesale" },
      { recordId: orderId, key: "custom:weight", value: 0 },
      { recordId: orderId, key: "custom:hidden", value: "private" },
      { recordId: "14", key: "custom:sales_channel", value: "market" },
    ],
  })

  assert.deepEqual(result, [
    { ...active, "metadata:custom:sales_channel": "wholesale", "metadata:custom:weight": 0 },
    other,
    missingCompany,
  ])
  assert.strictEqual(result[1], other)
  assert.strictEqual(rowsWithOrderCustomFields(rows, "7", { fields: [], values: [] }), rows)
})
