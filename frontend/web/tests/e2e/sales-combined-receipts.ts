import { expect, type Locator, type Page, type Route } from "@playwright/test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { ledgerSnapshot } from "../../lib/reviewed-finance-steps"
import { toCreateInvoiceFromSaleOrderParams, toCreateSaleOrderLineParams, toCreateSaleOrderParams } from "../../lib/sales-create-params"
import { create, id } from "./cov-scheduler-manufacturing-fixtures"
import { postGeneratedOperationOk } from "./generated-operation"
import { field, idOf, pollRow, queryRows, tagOf, type QueryRow } from "./pretenant-support"

type Fields = Record<string, string>
type ReceiptTest = {
  workflow: Locator
  companyId: number
  organizationId: number
  orderId: number | null
  input: {
    partner_id: number | null
    warehouse_id: number | null
    pricelist_id: number | null
    currency_id: number | null
    order_lines: { product_id: number | null; uom_id: number | null }[]
  }
  reference: string
  click: (button: string) => Promise<void>
  advance: (step: string, fields?: Fields) => Promise<void>
  bankJournalId: string
  invoiceFields: Fields
  postFields: Fields
}

/** Start with the chat-approved order's posted invoice. The two other
 * orders use native invoice-on-order billing in the same fixture company. */
export async function verifyCombinedReceipts(page: Page, test: ReceiptTest) {
  const { workflow, companyId, organizationId, orderId, input, reference, click, advance, bankJournalId } = test
  const partnerId = input.partner_id
  if (!orderId || !partnerId) throw new Error("Missing primary Sales record")
  const scoped = (resource: string) => `${resource}?companyId=${companyId}`
  const prices = await queryRows(page, scoped("pricelists"))
  const customer = (await queryRows(page, scoped("contacts"))).find(row =>
    field(row, "isCustomer", "is_customer") === true && id(row) !== partnerId && !idOf(field(row, "parentId", "parent_id")))
  if (!customer) throw new Error("The combined receipt scenario needs a second customer")
  const otherCustomer = id(customer)

  async function otherOrder(buyer: number, ref: string) {
    const params = toCreateSaleOrderParams({
      partnerId: buyer, pricelistId: input.pricelist_id, warehouseId: input.warehouse_id,
      invoicePolicy: "order", clientOrderRef: ref,
    }, prices, BigInt(companyId))
    const line = toCreateSaleOrderLineParams({
      productId: input.order_lines[0]!.product_id, uomId: input.order_lines[0]!.uom_id, quantity: 6,
    })
    const invoice = toCreateInvoiceFromSaleOrderParams(test.invoiceFields, { partnerInvoiceId: BigInt(buyer) })
    if (!params || !line || !invoice) throw new Error("Missing fixture terms for combined Sales payment")
    const order = await create(page, "sale-orders", "create_sale_order", {
      params: stdbParamsToJson({ ...params, orderLines: [line] }, "CreateSaleOrderParams"),
    }, row => field(row, "clientOrderRef", "client_order_ref") === ref, () => queryRows(page, scoped("sale-orders")))
    const saleOrderId = id(order)
    await postGeneratedOperationOk(page, "confirm_sales_order", { companyId, orderId: saleOrderId })
    await postGeneratedOperationOk(page, "create_invoice_from_sale_order", {
      saleOrderId, params: stdbParamsToJson(invoice, "CreateInvoiceFromSaleOrderParams"),
    })
    const bill = await pollRow(page, scoped("account-moves"),
      row => idOf(field(row, "saleOrderId", "sale_order_id")) === saleOrderId, `invoice for order #${saleOrderId}`)
    const invoiceId = id(bill)
    await postGeneratedOperationOk(page, "post_invoice", {
      moveId: invoiceId, cogsAccountId: BigInt(test.postFields.cogsAccountId),
      inventoryAccountId: BigInt(test.postFields.inventoryAccountId),
    })
    return { orderId: saleOrderId, invoiceId }
  }

  async function move(moveId: number, total: number, residual: number, buyer: number, saleId?: number) {
    const response = await page.request.get(`/api/authoritative/account-moves/${moveId}?companyId=${companyId}&includeRelations=true`)
    expect(response.ok(), await response.text()).toBe(true)
    const { data, relations } = await response.json()
    expect(id(data)).toBe(moveId)
    expect(idOf(data.companyId)).toBe(companyId)
    expect(idOf(data.organizationId)).toBe(organizationId)
    expect(idOf(data.currencyId)).toBe(input.currency_id)
    expect(idOf(data.partnerId)).toBe(buyer)
    if (saleId) expect(idOf(data.saleOrderId)).toBe(saleId)
    expect(data.amountTotal).toBe(total)
    expect(data.amountResidual).toBe(residual)
    expect(ledgerSnapshot(data, relations.lines, "posted"), `posted ledger for #${moveId}`).toBeTruthy()
    return relations.lines as QueryRow[]
  }

  await expect(workflow.getByRole("button", { name: "Review · Combine orders" })).toBeVisible()
  const primary = await page.request.get(`/api/accounting/sales-invoice-results/${companyId}/${orderId}/1`)
  expect(primary.ok(), await primary.text()).toBe(true)
  const invoiceId = id((await primary.json()).data)
  const second = await otherOrder(partnerId, `${reference}-second`)
  const mismatch = await otherOrder(otherCustomer, `${reference}-other`)
  await move(invoiceId, 80, 80, partnerId, orderId)
  await move(second.invoiceId, 60, 60, partnerId, second.orderId)
  await move(mismatch.invoiceId, 60, 60, otherCustomer, mismatch.orderId)

  const path = `/api/accounting/reviewed-sales/${companyId}/${orderId}`
  const receipt = async (target: number, sequence = 1) => {
    const response = await page.request.get(`/api/accounting/reviewed-sales/${companyId}/${target}/collections/${sequence}`)
    expect(response.ok(), await response.text()).toBe(true)
    return (await response.json()).data
  }
  const ref = `${reference}-combined`
  const date = new Date().toISOString().slice(0, 10)
  const share = (order: number, invoice: number, balance: number, amount: number) => ({
    orderId: String(order), sequence: 1, balances: [[String(invoice), balance]], amount,
  })
  const firstShare = share(orderId, invoiceId, 80, 50)
  const secondShare = share(second.orderId, second.invoiceId, 60, 40)
  const request = {
    kind: "combined", orders: [firstShare, secondShare], amount: 90,
    journalId: bankJournalId, dateMicros: Date.parse(date) * 1000, reference: ref,
  }
  const reject = async (data: typeof request, reason: string) => {
    const result = await page.request.post(path, { data })
    expect(result.status()).toBe(422)
    expect(await result.text()).toContain(reason)
  }
  await reject({ ...request, orders: [firstShare, share(mismatch.orderId, mismatch.invoiceId, 60, 40)] },
    "All orders must be distinct confirmed sales for this customer, company and currency")
  for (const target of [orderId, second.orderId, mismatch.orderId]) expect(await receipt(target)).toBeNull()

  await click("Review · Combine orders")
  const others = workflow.getByLabel("Other order IDs, separated by commas")
  await others.fill(String(mismatch.orderId))
  await click("Check balances")
  await expect(workflow.getByRole("alert")).toContainText("Review the order in Sales")
  await expect(workflow.getByRole("button", { name: "Combine orders", exact: true })).toBeDisabled()
  await others.fill(String(second.orderId))
  await click("Check balances")
  await expect(workflow.getByText(`Order #${orderId} · Invoice #${invoiceId} · 80`)).toBeVisible()
  await expect(workflow.getByText(`Order #${second.orderId} · Invoice #${second.invoiceId} · 60`)).toBeVisible()
  const fields: Fields = { journalId: bankJournalId, date, ref, [`share-${orderId}`]: "50", [`share-${second.orderId}`]: "40" }
  for (const [name, value] of Object.entries(fields)) await workflow.locator(`input[name="${name}"]`).fill(value)
  await expect(workflow.getByLabel("Total payment received")).toHaveValue("90")
  const authorization = workflow.getByRole("checkbox")
  await authorization.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }))
  await authorization.check()

  // Commit through the real endpoint, then lose the browser response.
  // The card should recover the saved receipt without another UI command.
  const attempts: (typeof request)[] = []
  const loseResponse = async (route: Route) => {
    attempts.push(route.request().postDataJSON())
    const response = await route.fetch()
    expect(response.ok(), await response.text()).toBe(true)
    await route.abort("connectionreset")
  }
  await page.route(`**${path}`, loseResponse)
  try {
    await click("Combine orders")
    await expect(workflow.getByText(`Order #${orderId} · Apply 50 of 80`)).toBeVisible()
    await expect(workflow.getByText(`Order #${second.orderId} · Apply 40 of 60`)).toBeVisible()
  } finally {
    await page.unroute(`**${path}`, loseResponse)
  }
  expect(attempts).toEqual([request])
  const paymentId = id(await receipt(orderId))
  expect(id(await receipt(second.orderId))).toBe(paymentId)
  await advance("Post payment")
  await expect(workflow.getByText(`Apply in order to #${invoiceId}, #${second.invoiceId}.`)).toBeVisible()
  await advance("Reconcile payment")
  await expect(workflow.getByText(`Invoice #${invoiceId} · Balance 30`)).toBeVisible()

  // A retry of the original request is safe even after reconciliation.
  // Reusing its old balances for a new receipt must fail.
  const replay = await page.request.post(path, { data: attempts[0] })
  expect(replay.ok(), await replay.text()).toBe(true)
  await reject({ ...request, reference: `${ref}-stale`, orders: request.orders.map(order => ({ ...order, sequence: 2 })) },
    "Order receipts or outstanding invoices changed")
  const payment = await receipt(orderId)
  expect(id(payment)).toBe(paymentId)
  expect(tagOf(payment.state)).toBe("paid")
  expect(payment.orders).toEqual(request.orders)
  expect(payment.amount).toBe(90)
  expect(payment.reconciledInvoiceIds.map(idOf)).toEqual([invoiceId, second.invoiceId])
  expect(await receipt(second.orderId)).toEqual(payment)
  for (const target of [orderId, second.orderId]) expect(await receipt(target, 2)).toBeNull()
  expect(await receipt(mismatch.orderId)).toBeNull()
  const matches = (await queryRows(page, scoped("account-payments"))).filter(row => field(row, "ref", "ref_") === ref)
  expect(matches.map(row => id(row))).toEqual([paymentId])
  const paymentLines = await move(id(payment, "moveId", "move_id"), 90, 0, partnerId)
  expect(paymentLines.map(row => idOf(field(row, "paymentId", "payment_id")))).toEqual([paymentId, paymentId])
  expect(paymentLines.map(row => row.debit).sort()).toEqual([0, 90])
  expect(paymentLines.map(row => row.credit).sort()).toEqual([0, 90])
  await move(invoiceId, 80, 30, partnerId, orderId)
  await move(second.invoiceId, 60, 20, partnerId, second.orderId)
  await move(mismatch.invoiceId, 60, 60, otherCustomer, mismatch.orderId)
}
