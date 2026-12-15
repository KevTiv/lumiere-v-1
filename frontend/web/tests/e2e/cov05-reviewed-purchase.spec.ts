import { expect, test, type Page } from "@playwright/test"
import { toCreatePurchaseOrderOnceParams } from "@lumiere/query-hooks/hooks/purchasing-order-invocation"
import {
  paymentParamsToJson, toCreatePaymentParamsFromManualForm, updateAccountMoveLineParamsToJson,
} from "@lumiere/erp-shared/accounting-create-params"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { billLineCorrectionParams } from "../../app/(modules)/accounting/bill-line-correction"
import { toAddPurchaseOrderLineParams, toCreateBillFromPurchaseOrderParams } from "../../lib/purchasing-create-params"
import { postGeneratedOperation, postGeneratedOperationOk } from "./generated-operation"
import {
  assertMoveLinesBalanced, fetchCurrencyIdByCode, fetchDefaultCompanyId, fetchOnlyPurchaseOrderLineId,
  fetchPaymentIdByExactReference, fetchPurchaseOrderIdByExactOrigin, fetchVendorPartnerIdByName,
  gotoModule, openErpAiChat, smokeName,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"
import { field, idOf, provisionActor, queryRows, tagOf, withActor, type QueryRow } from "./pretenant-support"
import {
  fetchPurchaseLineReceiptMoves, fetchPurchaseOrderInvoiceIds, fetchVendorBillById, SEEDED_VENDOR_NAME,
} from "./purchasing-order-fixtures"

function key(value: unknown): number {
  const id = idOf(value)
  if (!id || !Number.isSafeInteger(id) || id < 0) throw new Error("Missing purchase fixture identity")
  return id
}

async function review(page: Page, action: string, id: number, operation: string) {
  await page.getByTestId("erp-ai-chat-input").fill(`/review ${action} #${id}`)
  await page.getByTestId("erp-ai-chat-send").click()
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await expect(page.getByLabel(/· Record ID$/)).toHaveValue(String(id))
  await button("Review record").click()
  const confirm = page.getByRole("checkbox", { name: `I authorize “${action}” for record #${id}.` })
  await expect(confirm).not.toBeChecked()
  await expect(button(action)).toBeDisabled()
  await confirm.check()
  const [response] = await Promise.all([
    page.waitForResponse(res => matchesOperationResponse(res, `erp.${operation}`)),
    button(action).click(),
  ])
  expect(response.ok(), await response.text()).toBe(true)
  await expect(page.getByRole("status").filter({ hasText: `Verified · ${action} · #${id} ·` })).toBeVisible()
}

test("COV-05 reviewed purchase settles only the received quantity after independent price correction",
  { tag: ["@p0", "@cov05", "@dev-fixture"] }, async ({ page, browser }) => {
    test.setTimeout(360_000)
    const companyId = await fetchDefaultCompanyId(page)
    const partnerId = await fetchVendorPartnerIdByName(page, SEEDED_VENDOR_NAME)
    const currencyId = await fetchCurrencyIdByCode(page, "USD")
    const origin = smokeName("reviewed-purchase")
    const date = new Date().toISOString().slice(0, 10)
    const rows = (resource: string, actor = page) => queryRows(actor, `${resource}?companyId=${companyId}`)
    async function one(resource: string, select: (row: QueryRow) => boolean, actor = page) {
      const selected = (await rows(resource, actor)).filter(select)
      expect(selected, resource).toHaveLength(1)
      return selected[0]!
    }
    const exact = (resource: string, id: number, actor = page) => one(resource, row => idOf(row.id) === id, actor)
    const byCode = async (resource: string, code: string) => key((await one(resource, row =>
      row.code === code && idOf(field(row, "companyId", "company_id")) === companyId)).id)

    const creation = await page.request.post("/api/operations/erp.create_purchase_order_once", { data: {
      companyId, params: { operation_key: crypto.randomUUID(), ...toCreatePurchaseOrderOnceParams({ partnerId, currencyId, origin }) },
    } })
    expect(creation.ok(), await creation.text()).toBe(true)
    const orderId = await fetchPurchaseOrderIdByExactOrigin(page, partnerId, origin)
    const product = await one("products", row => row.name === "Lumiere Dev Laptop" && row.active !== false)
    const line = toAddPurchaseOrderLineParams({
      orderId, productId: key(product.id), uomId: key(field(product, "uomId", "uom_id")), quantity: 8, priceUnit: 10,
    })
    if (!line) throw new Error("Invalid purchase line")
    await postGeneratedOperationOk(page, "add_purchase_order_line", {
      orderId, params: stdbParamsToJson({ ...line, discount: 0, taxIds: [] }, "AddPurchaseOrderLineParams"),
    })
    const lineId = await fetchOnlyPurchaseOrderLineId(page, orderId)
    await gotoModule(page, "/overview")
    await openErpAiChat(page)
    await review(page, "Confirm purchase order", orderId, "confirm_purchase_order")

    const open = await fetchPurchaseLineReceiptMoves(page, lineId)
    expect(open).toHaveLength(1)
    const target = open[0]!
    const receive = {
      companyId, lineId, params: { operation_key: crypto.randomUUID(), quantity: 3, lot_id: { none: [] },
        expected_received: 0, expected_move_id: { some: target.id }, expected_picking_id: { some: target.pickingId } },
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await page.request.post("/api/operations/erp.receive_po_line_once", { data: receive })
      expect(result.ok(), await result.text()).toBe(true)
    }
    const stock = await fetchPurchaseLineReceiptMoves(page, lineId)
    expect(stock).toHaveLength(2)
    expect(stock.filter(move => move.isDone)).toEqual([{ ...target, state: "done", isDone: true }])
    const remaining = stock.find(move => !move.isDone)!
    expect(remaining.pickingId).not.toBe(target.pickingId)
    expect(Number(field(await exact("stock-moves", target.id), "quantityDone", "quantity_done"))).toBe(3)
    expect(Number(field(await exact("stock-moves", remaining.id), "productUomQty", "product_uom_qty"))).toBe(5)

    const bill = toCreateBillFromPurchaseOrderParams({
      journalId: await byCode("account-journals", "BILL"), defaultExpenseAccountId: await byCode("account-accounts", "5000"),
      payableAccountId: await byCode("account-accounts", "2000"), invoiceDate: date,
    }, { partnerId: BigInt(partnerId) })
    if (!bill) throw new Error("Invalid vendor bill")
    const charge = { purchaseOrderId: orderId, params: stdbParamsToJson({
      journalId: bill.journalId, defaultExpenseAccountId: bill.defaultExpenseAccountId, invoiceDate: bill.invoiceDate,
      expenseLine: stdbParamsToJson(bill.expenseLine, "AddAccountMoveLineParams"),
      payableLine: stdbParamsToJson(bill.payableLine, "AddAccountMoveLineParams"),
    }, "CreateBillFromPurchaseOrderParams") }
    await postGeneratedOperationOk(page, "create_bill_from_purchase_order", charge)
    expect((await postGeneratedOperation(page, "create_bill_from_purchase_order", charge)).status).toBe(422)
    const invoiceIds = await fetchPurchaseOrderInvoiceIds(page, orderId)
    expect(invoiceIds).toHaveLength(1)
    const billId = invoiceIds[0]!
    const draft = { id: billId, state: "Draft", moveType: "InInvoice", invoiceOrigin: `PO${orderId}`, amountTotal: 30 }
    expect(await fetchVendorBillById(page, billId)).toEqual(draft)
    const source = await exact("purchase-order-lines", lineId)
    const linked = field(source, "invoiceLines", "invoice_lines") as unknown[]
    expect(linked).toHaveLength(1)
    const expenseId = key(linked[0])
    async function correction(actor: Page, before: number, after: number) {
      const expense = await exact("account-move-lines", expenseId, actor)
      expect(idOf(field(expense, "moveId", "move_id"))).toBe(billId)
      expect(Number(expense.quantity)).toBe(3)
      expect(Number(field(expense, "priceUnit", "price_unit"))).toBe(before)
      const params = billLineCorrectionParams(expense, { quantity: 3, priceUnit: after }, BigInt(companyId))
      return { lineId: expenseId, params: updateAccountMoveLineParamsToJson(params) }
    }
    await postGeneratedOperationOk(page, "update_account_move_line", await correction(page, 10, 12))
    const blocked = await postGeneratedOperation(page, "post_account_move", { moveId: billId })
    expect(blocked.status).toBe(422)
    expect(blocked.error).toMatch(/three-way match failed.*bill price/i)
    expect(await fetchVendorBillById(page, billId)).toEqual({ ...draft, amountTotal: 36 })

    const reviewer = await provisionActor(page, "purchase-match", [
      "account_move:read", "account_move:write", "account_move_line:read", "account_move_line:write",
      "purchase_order:read", "purchase_order_line:read",
    ], companyId)
    await withActor(browser, reviewer, async finance => {
      const poLine = await exact("purchase-order-lines", lineId, finance)
      expect(idOf(field(poLine, "orderId", "order_id"))).toBe(orderId)
      expect(Number(field(poLine, "qtyReceived", "qty_received"))).toBe(3)
      const price = Number(field(poLine, "priceUnit", "price_unit"))
      expect(price).toBe(10)
      const fix = await correction(finance, 12, price)
      await postGeneratedOperationOk(finance, "update_account_move_line", fix)
      expect((await postGeneratedOperation(finance, "update_account_move_line", fix)).status).toBe(422)
    })
    await page.bringToFront()
    expect(await fetchVendorBillById(page, billId)).toEqual(draft)
    await review(page, "Post vendor bill", billId, "post_account_move")
    await assertMoveLinesBalanced(page, billId)
    const posted = await exact("account-moves", billId)
    expect(Number(field(posted, "amountResidual", "amount_residual"))).toBe(30)
    expect(idOf(field(posted, "partnerId", "partner_id"))).toBe(partnerId)

    const ref = smokeName("purchase-payment")
    const payment = toCreatePaymentParamsFromManualForm({
      partnerId, amount: 30, currencyId, date, journalId: await byCode("account-journals", "BNK"),
      partnerType: "Supplier", paymentType: "OutBound", ref,
    }, BigInt(companyId))
    if (!payment) throw new Error("Invalid vendor payment")
    const request = { params: paymentParamsToJson(payment) }
    await postGeneratedOperationOk(page, "create_payment", request)
    const paymentId = await fetchPaymentIdByExactReference(page, partnerId, ref, { state: "NotPaid" })
    await review(page, "Post vendor payment", paymentId, "post_payment")
    const allocation = { paymentId, invoiceIds: [billId], isBill: true }
    await postGeneratedOperationOk(page, "register_payment_on_invoice", allocation)
    await postGeneratedOperationOk(page, "create_payment", request)
    expect((await postGeneratedOperation(page, "register_payment_on_invoice", allocation)).status).toBe(422)
    expect(await fetchPaymentIdByExactReference(page, partnerId, ref)).toBe(paymentId)
    const paid = await exact("account-payments", paymentId)
    expect(tagOf(paid.state)).toBe("paid")
    expect((field(paid, "reconciledBillIds", "reconciled_bill_ids") as unknown[]).map(key)).toEqual([billId])
    await assertMoveLinesBalanced(page, key(field(paid, "moveId", "move_id")))
    const settled = await exact("account-moves", billId)
    expect(Number(field(settled, "amountResidual", "amount_residual"))).toBe(0)
    expect(tagOf(field(settled, "paymentState", "payment_state"))).toBe("paid")
    expect(await fetchPurchaseOrderInvoiceIds(page, orderId)).toEqual([billId])
    const final = await exact("purchase-order-lines", lineId)
    expect(Number(field(final, "productQty", "product_qty"))).toBe(8)
    expect(Number(field(final, "qtyReceived", "qty_received"))).toBe(3)
    expect(Number(field(final, "qtyInvoiced", "qty_invoiced"))).toBe(3)
    expect(await fetchPurchaseLineReceiptMoves(page, lineId)).toEqual(stock)
  })
