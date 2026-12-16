import assert from "node:assert/strict"
import test from "node:test"
import { orderToCashRows } from "@lumiere/query-hooks/hooks/order-to-cash"
import { distributorCollection, distributorElapsedDays, distributorFollowup, overdueDispatches } from "./distributor-followup"

const scope = { organizationId: 7n, companyId: 9n }
const order = { ...scope, id: 8, userId: "sales", state: "Sale", confirmationDate: "2026-03-19" }
const delivered = { ...scope, id: 3, saleId: 8, state: "done", userId: "driver", dateDone: "2026-03-22" }
const pending = { ...delivered, id: 4, state: "assigned", userId: "picker", scheduledDate: "2026-03-23" }
const invoice = {
  ...scope,
  id: 5,
  saleOrderId: 8,
  invoiceUserId: "invoice",
  invoiceDateDue: "2026-03-30",
  moveType: "OutInvoice",
  state: "posted",
  amountResidual: 15,
}
const now = BigInt(Date.parse("2026-04-04")) * 1000n

test("partial shipment opens only the pending picking, with its own assignee", () => {
  const pickings = [delivered, pending, { ...pending, id: 12, companyId: 2n, scheduledDate: "2026-03-20" }]
  const [row] = orderToCashRows([order], pickings, [], [], scope, now)
  const result = distributorFollowup(row!, scope, [order], pickings, [])
  assert.equal(result?.owner, "picker")
  assert.equal(result?.date, Date.parse("2026-03-23"))
  assert.match(result?.href ?? "", /transfers\/4/)
})

test("uses latest delivery for billing and the earliest unsettled due date for collections", () => {
  const pickings = [delivered, { ...delivered, id: 4, dateDone: "2026-03-23" }]
  const [row] = orderToCashRows([order], pickings, [], [], scope, now)
  assert.equal(distributorFollowup(row!, scope, [order], pickings, [])?.date, Date.parse("2026-03-23"))
  const invoices = [invoice, { ...invoice, id: 7, invoiceDateDue: "2026-03-28", amountResidual: 0 }]
  const [unpaid] = orderToCashRows([order], pickings, invoices, [], scope, now)
  const result = distributorFollowup(unpaid!, scope, [order], pickings, invoices)
  assert.equal(result?.owner, "invoice")
  assert.equal(distributorElapsedDays(result!.date!, Date.parse("2026-04-04T20:00:00Z")), -5)
  assert.equal(distributorFollowup(unpaid!, scope, [{ ...order, companyId: 8n }], pickings, invoices), null)
})

test("uses scoped timestamps and omits the pending owner if a split cannot be ordered", () => {
  const pendingWire = {
    id: "21",
    company_id: "9",
    organization_id: "7",
    sale_id: { some: "8" },
    state: "assigned",
    user_id: { some: { __identity__: "0xABC" } },
    scheduled_date: { some: { __timestamp_micros_since_unix_epoch__: "1774051200000000" } },
  }
  const pickings = [pending, pendingWire]
  const [row] = orderToCashRows([order], pickings, [], [], scope, now)
  assert.ok(row)
  const step = distributorFollowup(row, scope, [order], pickings, [])
  assert.equal(step?.date, 1774051200000)
  assert.deepEqual(step?.owner, pendingWire.user_id)
  assert.match(step?.href ?? "", /transfers\/21/)
  const redacted = distributorFollowup(
    row,
    scope,
    [order],
    [pending, { ...pendingWire, scheduled_date: undefined }],
    [],
  )
  assert.equal(redacted?.kind, "confirmed")
  assert.equal(redacted?.href, null)
  assert.equal(distributorFollowup(row, scope, [order, order], pickings, []), null)
})

test("overdue dispatches use the exact pending handoff and roll over on its next UTC date", () => {
  const pickings = [
    delivered,
    pending,
    { ...pending, id: 8, state: "cancelled", scheduledDate: "2026-03-20" },
    { ...pending, id: 9, isReturn: true, scheduledDate: "2026-03-19" },
    { ...pending, id: 10, companyId: 13n, scheduledDate: "2026-03-19" },
    { ...pending, id: 11, scheduledDate: "2026-03-28" },
  ]
  const rows = orderToCashRows([order], pickings, [], [], scope, now)
  assert.equal(overdueDispatches(rows, scope, [order], pickings, "2026-03-23").size, 0)
  assert.deepEqual([...overdueDispatches(rows, scope, [order], pickings, "2026-03-24")], [[8n, "2026-03-23"]])
  assert.equal(overdueDispatches(rows, scope, [order, order], pickings, "2026-03-24").size, 0)
})

test("missing status, missing dates and ambiguous split shipments never flag dispatches", () => {
  for (const pickings of [
    [],
    [delivered],
    [{ ...pending, state: "" }],
    [{ ...pending, state: "draft" }],
    [{ ...pending, scheduledDate: "" }],
    [pending, pending],
    [pending, { ...pending, id: 14, scheduledDate: "" }],
  ]) {
    const rows = orderToCashRows([order], pickings, [], [], scope, now)
    assert.equal(overdueDispatches(rows, scope, [order], pickings, "2026-04-04").size, 0)
  }
})

test("one scoped order follows credit, dispatch and collection without guessing a payment", () => {
  const orders = [{ ...order, partnerId: 88 }]
  const holds = [{ ...scope, partnerId: 88, paymentHold: true }]
  const [blocked] = orderToCashRows(orders, [pending], [], holds, scope, now)
  assert.equal(blocked?.stage, "to_deliver")
  assert.deepEqual(blocked?.exceptions, ["delivery_incomplete", "credit_hold"])

  const completed = [{ ...pending, state: "done" }]
  const [billable] = orderToCashRows(orders, completed, [], [], scope, now)
  assert.equal(billable?.stage, "to_invoice")
  assert.deepEqual(billable?.exceptions, ["not_invoiced"])
  const others = [
    { ...invoice, id: 6, saleOrderId: 99 },
    { ...invoice, id: 7, state: "draft" },
    { ...invoice, id: 8, companyId: 10n },
  ]
  const [due] = orderToCashRows(orders, completed, [invoice, ...others], [], scope, now)
  assert.ok(due)
  assert.equal(due.stage, "to_collect")
  assert.deepEqual(due.exceptions, ["collection_overdue"])
  assert.equal(due.openBalance, 15)
  const receipt = { ...scope, id: "9007199254740993", state: "Paid", reconciledInvoiceIds: [5n] }
  const payments = [
    receipt,
    { ...receipt, id: 2, state: "draft" },
    { ...receipt, id: 3, reconciledInvoiceIds: [6n, 7n, 8n] },
    { ...receipt, id: 4, organizationId: 101n },
    { ...receipt, id: 5, companyId: 101n },
  ]
  const collection = distributorCollection(due, scope, payments)
  assert.deepEqual(collection.payments?.map(({ id }) => id), [9007199254740993n])
  assert.deepEqual(distributorCollection(due, scope, payments.toReversed()), collection)
  assert.equal(due.stage, "to_collect", "a linked receipt alone cannot settle the invoice")
  const [paid] = orderToCashRows(orders, completed, [{ ...invoice, amountResidual: 0 }, ...others], [], scope, now)
  assert.equal(paid?.stage, "settled")
  assert.deepEqual(paid?.exceptions, [])
})

test("ambiguous receipt and invoice identities hide payment links", () => {
  const receipt = { ...scope, id: 9, state: "Paid", reconciledInvoiceIds: [5n] }
  for (const invoices of [[invoice], [invoice, invoice]]) {
    const [row] = orderToCashRows([order], [delivered], invoices, [], scope, now)
    assert.ok(row)
    const payments = invoices.length === 1 ? [receipt, receipt] : [receipt]
    const result = distributorCollection(row, scope, payments)
    assert.deepEqual(result.payments, [])
    assert.equal(result.paymentNotice, "invariant_failure")
  }
})
