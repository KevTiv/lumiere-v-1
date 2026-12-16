import assert from "node:assert/strict"
import test from "node:test"
import { historyRecordHref } from "./history-record-href"

test("history links preserve exact record identity and canonical record owners", () => {
  assert.equal(historyRecordHref("sale_order", "18446744073709551615"), "/sales/orders/18446744073709551615")
  assert.equal(historyRecordHref("expense_sheet", "7"), "/expenses/reports/7")
  assert.equal(historyRecordHref("stock_picking", "42"), "/inventory/transfers/42")
  const product = new URL(historyRecordHref("product", "7")!, "https://erp.example")
  assert.equal(product.pathname, "/products")
  assert.equal(product.searchParams.get("filter"), "id:7")
  assert.equal(product.searchParams.get("tab"), "products")
})

test("expanded Activity opens exact source records after they leave review queues", () => {
  const id = "9007199254740993"
  for (const [table, path] of Object.entries({
    hr_leave: "/hr?tab=leaves&filter=id%3A",
    stock_move: "/inventory?tab=stock-moves&filter=id%3A",
    project_task: "/projects?tab=tasks&filter=id%3A",
    project_timesheet: "/projects?tab=timesheets&filter=id%3A",
    project_project: "/projects/",
    mrp_production: "/manufacturing/orders/",
    pos_session: "/pos/sessions/",
    proposal: "/proposals/",
    workflow_version: "/workflows?tab=versions&highlight=",
    workflow_instance: "/workflows?tab=instances&filter=id%3A",
  })) {
    assert.equal(historyRecordHref(table, id), path + id)
    assert.equal(historyRecordHref(table, "0"), undefined)
  }
})

test("unknown resources and malformed identifiers cannot construct destinations", () => {
  for (const id of ["0", "01", "-2", "18446744073709551616", "1/../2", undefined]) {
    assert.equal(historyRecordHref("sale_order", id), undefined)
  }
  assert.equal(historyRecordHref("unavailable_record", "2"), undefined)
})
