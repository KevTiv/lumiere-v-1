import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  toCreateAccountBankStatementLineParams,
  toCreateAccountBankStatementParams,
} from "@lumiere/erp-shared/accounting-create-params"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { toCreatePricelistItemParams, toCreatePricelistParams } from "../../lib/sales-create-params"
import { postGeneratedOperationOk } from "./generated-operation"
import { assertMoveLinesBalanced } from "./helpers"
import { field, idOf, queryRows, tagOf, type QueryRow } from "./pretenant-support"

type Fields = Record<string, string>
type SalesCase = {
  page: Page
  workflow: Locator
  companyId: number
  orderId: number | null
  reference: string
  bankJournalId: string
  click: (label: string) => Promise<void>
  advance: (label: string, fields?: Fields) => Promise<void>
}

function requiredId(value: unknown): number {
  const id = idOf(value)
  if (id == null || !Number.isSafeInteger(id) || id <= 0) throw new Error("Missing or invalid Sales fixture record ID")
  return id
}

/** One isolated rule, with no price override in the chat request. */
export async function createSalesTestPricelist(
  page: Page, organizationId: number, companyId: number, currencyId: number | null, productId: number | null, reference: string,
) {
  const name = `${reference}-pricelist`
  const list = toCreatePricelistParams({ name, currencyId: requiredId(currencyId) }, BigInt(companyId))
  if (!list) throw new Error("Invalid Sales fixture currency")
  await postGeneratedOperationOk(page, "create_pricelist", { params: stdbParamsToJson(list, "CreatePricelistParams") })
  const lists = (await queryRows(page, `pricelists?companyId=${companyId}`)).filter(row =>
    row.name === name && idOf(field(row, "organizationId", "organization_id")) === organizationId)
  expect(lists).toHaveLength(1)
  const pricelistId = requiredId(lists[0]?.id)
  const rule = toCreatePricelistItemParams({ pricelistId, productId: requiredId(productId), appliedOn: "Product", fixedPrice: 10 })
  if (!rule) throw new Error("Invalid Sales fixture rule")
  await postGeneratedOperationOk(page, "create_pricelist_item", { params: stdbParamsToJson(rule, "CreatePricelistItemParams") })
  return pricelistId
}

const pathFor = ({ companyId, orderId }: SalesCase) => `/api/accounting/reviewed-sales/${companyId}/${requiredId(orderId)}`

async function linked(sale: SalesCase, path: string): Promise<QueryRow> {
  const response = await sale.page.request.get(`${pathFor(sale)}/${path}`)
  expect(response.ok(), `Sales readback ${path}: ${response.status()}`).toBe(true)
  const { data } = await response.json()
  expect(data, `Expected a linked record for ${path}`).toBeTruthy()
  return data
}

async function current(sale: SalesCase, resource: string, id: number) {
  const response = await sale.page.request.get(`/api/authoritative/${resource}/${id}?companyId=${sale.companyId}&includeRelations=${resource !== "account-moves"}`)
  expect(response.ok(), `${resource} #${id}: ${response.status()}`).toBe(true)
  const result = await response.json()
  expect(requiredId(result.data.id)).toBe(id)
  return result
}

async function verifiedPayment(page: Page, row: QueryRow, amount: number, invoiceId: number) {
  expect(Number(row.amount)).toBe(amount)
  expect(tagOf(row.state)).toBe("paid")
  expect((field(row, "reconciledInvoiceIds", "reconciled_invoice_ids") as unknown[]).map(requiredId)).toEqual([invoiceId])
  await assertMoveLinesBalanced(page, requiredId(field(row, "moveId", "move_id")))
  return requiredId(row.id)
}

async function verifyResidual(sale: SalesCase, id: number, residual: number) {
  const { data } = await current(sale, "account-moves", id)
  expect(tagOf(data.state)).toBe("posted")
  expect(Number(data.amountResidual)).toBe(residual)
  expect(idOf(data.saleOrderId)).toBe(sale.orderId)
  return data
}

type BankCase = SalesCase & {
  organizationId: number
  partnerId: number | null
  currencyId: number | null
  invoiceId: number | null | undefined
}

async function createStatement(sale: BankCase) {
  const { page, companyId, reference, bankJournalId, currencyId } = sale
  const name = `${reference}-bank`
  const date = new Date().toISOString().slice(0, 10)
  const statement = toCreateAccountBankStatementParams({ name, reference, currencyId: requiredId(currencyId), date })
  if (!statement) throw new Error("Invalid Sales bank fixture")
  await postGeneratedOperationOk(page, "create_account_bank_statement", {
    companyId: BigInt(companyId), journalId: BigInt(bankJournalId),
    params: stdbParamsToJson(statement, "CreateAccountBankStatementParams"),
  })
  const statements = (await queryRows(page, `bank-statements?companyId=${companyId}`)).filter(row => field(row, "name") === name)
  expect(statements).toHaveLength(1)
  const statementId = requiredId(statements[0]?.id)
  const other = (await queryRows(page, `contacts?companyId=${companyId}`)).find(row =>
    idOf(row.id) !== sale.partnerId && field(row, "isCustomer", "is_customer") === true)
  const partnerId = requiredId(sale.partnerId)
  const otherId = requiredId(other?.id)
  for (const customer of [partnerId, otherId]) {
    const line = toCreateAccountBankStatementLineParams({ amount: 10, date, partnerId: customer, currencyId, transactionType: "manual" })
    if (!line) throw new Error("Invalid bank statement line")
    await postGeneratedOperationOk(page, "create_account_bank_statement_line", {
      companyId: BigInt(companyId), statementId: BigInt(statementId),
      params: stdbParamsToJson(line, "CreateAccountBankStatementLineParams"),
    })
  }
  const lines = async () => (await queryRows(page, `bank-statement-lines?companyId=${companyId}`))
    .filter(row => idOf(field(row, "statementId", "statement_id")) === statementId)
  const initial = await lines()
  expect(initial).toHaveLength(2)
  const lineFor = (id: number) => requiredId(initial.find(row => idOf(field(row, "partnerId", "partner_id")) === id)?.id)
  return { statementId, lineId: lineFor(partnerId), otherLineId: lineFor(otherId), lines }
}

/** Drop only the response to the actual bank write. A subsequent exact replay
 * must identify the same payment and settle no other statement line. */
export async function settleSalesByBank(sale: BankCase) {
  const { page, workflow, advance, click } = sale
  const invoiceId = requiredId(sale.invoiceId)
  const path = pathFor(sale)
  await verifyResidual(sale, invoiceId, 10)
  const { statementId, lineId, otherLineId, lines } = await createStatement(sale)
  const request = { kind: "bank", sequence: 1, balances: [[String(invoiceId), 10]], amount: 10, lineId: String(lineId) }
  const wrong = await page.request.post(path, { data: { ...request, lineId: String(otherLineId) } })
  expect(wrong.status()).toBe(422)
  expect(await wrong.text()).toContain("Check the customer and bank line amount")
  await verifyResidual(sale, invoiceId, 10)
  await page.route(`**${path}`, async route => {
    expect(route.request().postDataJSON()).toEqual(request)
    const result = await route.fetch()
    expect(result.ok(), await result.text()).toBe(true)
    await route.abort("connectionreset")
  }, { times: 1 })
  await advance("Reconcile bank statement line", { bankLineId: String(lineId) })
  await expect(workflow.getByText("Reconciled · Invoice balance 0")).toBeVisible()
  const original = await linked(sale, "collections/1")
  const paymentId = await verifiedPayment(page, original, 10, invoiceId)
  const replay = await page.request.post(path, { data: request })
  expect(replay.ok(), await replay.text()).toBe(true)
  await click("Refresh workflow")
  await expect(workflow.getByText(`Bank statement line #${lineId} · Reconciled`)).toBeVisible()
  const confirmed = await linked(sale, "collections/1")
  expect(requiredId(confirmed.id)).toBe(paymentId)
  const bank = confirmed.bankLine as QueryRow
  expect(requiredId(bank.id)).toBe(lineId)
  expect(requiredId(bank.statementId)).toBe(statementId)
  expect(idOf(bank.organizationId)).toBe(sale.organizationId)
  expect((bank.paymentIds as unknown[]).map(requiredId)).toEqual([paymentId])
  expect(Number(bank.amountResidual)).toBe(0)
  expect(bank.isReconciled).toBe(true)
  const other = (await lines()).find(row => idOf(row.id) === otherLineId)
  expect(field(other, "paymentIds", "payment_ids")).toEqual([])
  expect(field(other, "isReconciled", "is_reconciled")).toBe(false)
  expect(Number(field(other, "amountResidual", "amount_residual"))).toBe(10)
  await verifyResidual(sale, invoiceId, 0)
  await assertMoveLinesBalanced(page, invoiceId)
}

type ReturnCase = SalesCase & { invoiceFields: Fields; postingFields: Fields }

/** Replay only a request captured from the operator's confirmed chat action. */
async function reviewedCommand(sale: SalesCase, label: string, fields: Fields, expected: QueryRow) {
  const path = pathFor(sale)
  const [response] = await Promise.all([
    sale.page.waitForResponse(res => new URL(res.url()).pathname === path && res.request().method() === "POST"),
    sale.advance(label, fields),
  ])
  expect(response.ok(), await response.text()).toBe(true)
  const data = response.request().postDataJSON()
  expect(data).toMatchObject(expected)
  const replay = await sale.page.request.post(path, { data })
  expect(replay.ok(), await replay.text()).toBe(true)
  return data
}

async function exchangeFirstReturn(sale: ReturnCase, returnId: number, lineId: string) {
  const { page, workflow, advance } = sale
  const path = pathFor(sale)
  await page.route(`**${path}`, async route => {
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({
      kind: "exchange", returnId: String(returnId), sequence: 1, lineId, quantity: 2, priceUnit: 10, total: 20,
    })
    const stale = await page.request.post(path, { data: { ...body, revision: body.revision - 1 } })
    expect(stale.status()).toBe(422)
    const committed = await route.fetch()
    expect(committed.ok(), await committed.text()).toBe(true)
    const replay = await page.request.post(path, { data: body })
    expect(replay.ok(), await replay.text()).toBe(true)
    const changed = await page.request.post(path, { data: { ...body, quantity: 1, total: 10 } })
    expect(changed.status()).toBe(422)
    await route.abort("connectionreset")
  }, { times: 1 })
  await advance("Create replacement draft")
  const link = workflow.getByRole("link", { name: /Replacement #/ })
  await expect(link).toBeVisible()
  const replacement = await linked(sale, "exchanges/1")
  const replacementId = requiredId(replacement.id)
  await expect(link).toHaveAttribute("href", `/sales/orders/${replacementId}`)
  await expect(workflow.getByRole("button", { name: "Review · Create replacement draft" })).toHaveCount(0)
  const { data: draft, relations } = await current(sale, "sale-orders", replacementId)
  expect(idOf(draft.originSoId)).toBe(sale.orderId)
  expect(field(draft, "origin")).toBe(`exchange:RMA/${returnId}`)
  expect(tagOf(draft.state)).toBe("draft")
  expect(Number(draft.amountTotal)).toBe(20)
  expect(Number(draft.amountPaid)).toBe(0)
  expect(draft.invoiceIds).toEqual([])
  expect(draft.pickingIds).toEqual([])
  expect(relations.lines).toHaveLength(1)
  expect(Number(relations.lines[0].productUomQty)).toBe(2)
  expect(tagOf((await linked(sale, "returns/1")).state)).toBe("received")
}

async function receiveReturn(sale: ReturnCase, sequence: number, quantity: number) {
  const { page, workflow, advance, invoiceFields, postingFields } = sale
  const reason = `${sale.reference}-return-${sequence}`
  const request = await reviewedCommand(sale, "Request return", { quantity: String(quantity), reason }, {
    kind: "return", quantity, sequence, reason,
  })
  const receipt = await linked(sale, `returns/${sequence}`)
  const returnId = requiredId(receipt.id)
  await advance("Confirm return")
  await advance("Confirm incoming transfer")
  await advance("Reserve return")
  await advance("Receive returned goods")
  if (sequence === 1) {
    await test.step("Recover one unconfirmed replacement draft after a lost response", () =>
      exchangeFirstReturn(sale, returnId, String(request.lineId)))
  }
  await advance("Create credit note", invoiceFields)
  await advance("Post credit note", postingFields)
  await expect(workflow.getByText("Credit note posted.")).toBeVisible()

  const rma = await linked(sale, `returns/${sequence}`)
  expect(requiredId(rma.id)).toBe(returnId)
  expect(idOf(rma.saleOrderId)).toBe(sale.orderId)
  expect(tagOf(rma.state)).toBe("refunded")
  const pickingId = requiredId(rma.pickingId)
  const { data: picking, relations } = await current(sale, "stock-pickings", pickingId)
  expect(picking.isReturn).toBe(true)
  expect(field(picking, "pickingCode")).toBe("incoming")
  expect(tagOf(picking.state)).toBe("done")
  expect(relations.moves).toHaveLength(1)
  const move = relations.moves[0]
  expect(tagOf(move.state)).toBe("done")
  expect(idOf(move.saleLineId)).toBe(requiredId(request.lineId))
  expect(Number(move.quantityDone)).toBe(quantity)

  const creditId = requiredId(rma.creditMoveId)
  const credit = await verifyResidual(sale, creditId, quantity * 10)
  expect(Number(credit.amountTotal)).toBe(quantity * 10)
  expect(tagOf(credit.moveType).replaceAll("_", "")).toBe("outrefund")
  await assertMoveLinesBalanced(page, creditId)
  return { returnId, pickingId, creditId }
}

export async function returnAndRefundSales(sale: ReturnCase) {
  const { page, workflow, click, advance, reference, bankJournalId } = sale
  const first = await test.step("Receive two units and post the first credit for 20", () => receiveReturn(sale, 1, 2))
  const second = await test.step("Receive eight units and post a separate credit for 80", () => receiveReturn(sale, 2, 8))
  expect(first.returnId).not.toBe(second.returnId)
  expect(first.pickingId).not.toBe(second.pickingId)
  expect(first.creditId).not.toBe(second.creditId)
  const replacement = await linked(sale, "exchanges/1")
  expect(tagOf(replacement.state)).toBe("draft")
  await expect(workflow.getByRole("link", { name: `Replacement #${requiredId(replacement.id)}` })).toBeVisible()
  await expect(workflow.getByRole("button", { name: "Review · Request return" })).toHaveCount(0)
  const order = await current(sale, "sale-orders", requiredId(sale.orderId))
  expect(order.relations.lines).toHaveLength(1)
  expect(Number(order.relations.lines[0].qtyDelivered)).toBe(0)
  expect(Number(order.relations.lines[0].qtyInvoiced)).toBe(10)

  const refundIds = new Set<number>()
  for (const [index, amount] of [7, 13].entries()) {
    const refundSequence = index + 1
    const balance = index === 0 ? 20 : 13
    const fields = {
      journalId: bankJournalId, date: new Date().toISOString().slice(0, 10),
      ref: `${reference}-refund-${refundSequence}`, amount: String(amount),
    }
    const request = await reviewedCommand(sale, "Record customer refund", fields, {
      kind: "refund", sequence: 1, refundSequence, creditId: String(first.creditId), amount, balance,
    })
    await advance("Post refund")
    await expect(workflow.getByText(`Apply refund to credit #${first.creditId} · ${amount}`)).toBeVisible()
    await advance("Apply refund to credit")
    await expect(workflow.getByText(`Credit #${first.creditId} · Outstanding ${balance - amount}`)).toBeVisible()
    const payment = await linked(sale, `refunds/1?refundSequence=${refundSequence}`)
    expect(requiredId(payment.creditId)).toBe(first.creditId)
    expect(tagOf(payment.paymentType).replaceAll("_", "")).toBe("outbound")
    refundIds.add(await verifiedPayment(page, payment, amount, first.creditId))
    if (index === 0) {
      // The next ordinal remains unused when a refund exceeds the open credit.
      const excessive = await page.request.post(pathFor(sale), { data: {
        ...request, refundSequence: 2, amount: 14, balance: 13, reference: `${reference}-over-refund`,
      } })
      expect(excessive.status()).toBe(422)
      expect(await excessive.text()).toContain("Review the outstanding customer credit")
    }
    await verifyResidual(sale, first.creditId, balance - amount)
    await verifyResidual(sale, second.creditId, 80)
  }
  expect(refundIds.size).toBe(2)
  await click("Refresh workflow")
  await expect(workflow.getByText(`Credit #${first.creditId} · Outstanding 0`)).toBeVisible()
  await expect(workflow.getByText(`Credit #${second.creditId} · Outstanding 80`)).toBeVisible()
  await expect(workflow.getByRole("link", { name: /^Refund #/ })).toHaveCount(2)
}
