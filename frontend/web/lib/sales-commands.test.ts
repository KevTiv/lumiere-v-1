import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { salesScenario } from "../tests/sales-continuation-fixture"
import { submitSalesStep } from "./sales-commands"

test("the Sales commands carry the reviewed shipment, invoice baseline and payment ordinal to the ERP", async t => {
  const requests: { url: string; body: string }[] = []
  const { read, write, move } = salesScenario(true)
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: String(init?.body) })
    if (String(input).endsWith("done_stock_move")) move.quantityDone = 6
    return new Response("{}", { status: 200 })
  })
  for (let i = 0; i < 3; i++) await write(await read())
  const delivery = await read()
  const shipped = { "quantity-25": "6" }
  await submitSalesStep(4n, delivery, shipped)
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /reviewed-sales\/4\/24/)
  assert.deepEqual(JSON.parse(requests[0].body), { kind: "delivery", pickingId: "15", revision: 123,
    moves: [{ id: "25", lineId: "61", revision: 456, demand: 10, recorded: 0, quantity: 6 }] })
  await write(delivery, shipped)
  const bill = await read()
  await submitSalesStep(4n, bill, { journalId: "2", defaultIncomeAccountId: "7", receivableAccountId: "8" })
  assert.match(requests[1].url, /create_invoice_from_sale_order/)
  assert.ok(requests[1].body.includes(JSON.stringify(JSON.stringify({ salesBilling: bill.billing }))))
  await write(bill)
  await write(await read())
  for (const [i, amount] of ["25", "35"].entries()) {
    const current = await read()
    const values = { amount, date: "2026-03-01", ref: `Deposit-${amount}`, journalId: "4" }
    await submitSalesStep(4n, current, values)
    const request = requests[2 + i]
    assert.match(request.url, /create_payment/)
    assert.ok(request.body.includes(JSON.stringify(i ? "sales-invoice:71:2" : "sales-invoice:71")))
    assert.ok(request.body.includes(amount))
    await assert.rejects(write(current, values), /Response lost/)
    await write(await read())
    await write(await read())
  }
  assert.equal((await read()).stage, "prepare")
})

test("custom billing, deposits and bank settlement use the reviewed company and exact order", async t => {
  const calls: { url: string; body: Record<string, unknown> }[] = []
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) })
    return Response.json({})
  })
  const { read, write } = salesScenario(true)
  await write(await read())
  const step = await read()
  const date = "2026-03-01"
  await submitSalesStep(4n, { ...step, stage: "deposit" }, { amount: "20", ref: "Advance", date, journalId: "5" })
  assert.deepEqual(calls[0].body, { kind: "collection", sequence: 1, balances: [], amount: 20, journalId: "5",
    dateMicros: Date.parse(date) * 1000, reference: "Advance", deposit: true })
  for (let i = 0; i < 3; i++) await write(await read())
  const billing = await read()
  await submitSalesStep(4n, billing, { journalId: "1", defaultIncomeAccountId: "2", receivableAccountId: "4", "invoice-61": "3" })
  assert.ok(JSON.stringify(calls[1].body).includes(JSON.stringify(JSON.stringify({ salesBilling: { ...billing.billing, quantities: [3] } }))))
  const balances: [string, number][] = [["71", 10], ["72", 70]]
  const multi = { ...step, balances, balance: 80, collectionSequence: 2 }
  await submitSalesStep(4n, { ...multi, stage: "bank" }, { bankLineId: "17" })
  assert.deepEqual(calls[2].body, { kind: "bank", sequence: 2, balances, lineId: "17", amount: 80 })
  await submitSalesStep(4n, { ...multi, stage: "receive" }, { amount: "80", date, ref: "Combined", journalId: "5" })
  assert.deepEqual(calls[3].body, { kind: "collection", sequence: 2, balances, amount: 80, journalId: "5",
    dateMicros: Date.parse(date) * 1000, reference: "Combined", deposit: false })
  await submitSalesStep(4n, { ...step, stage: "startReturn" }, { lineId: "61", quantity: "2", reason: "Damaged" })
  assert.deepEqual(calls[4].body, { kind: "return", sequence: 1, lineId: "61", quantity: 2, reason: "Damaged" })
  for (const index of [0, 2, 3, 4]) assert.ok(calls[index].url.endsWith("/api/accounting/reviewed-sales/4/24"))
  const orders = [{ orderId: "24", sequence: 2, balances, amount: 8 },
    { orderId: "28", sequence: 3, balances: [["75", 50]] as [string, number][], amount: 20 }]
  const payment = { journalId: "5", date, ref: "Shares", amount: "28" }
  await submitSalesStep(4n, { ...multi, stage: "combined", orders }, payment)
  assert.deepEqual(calls[5].body, { kind: "combined", orders, amount: 28, journalId: "5",
    dateMicros: Date.parse(date) * 1000, reference: "Shares" })
  const credit = { sequence: 3, creditId: 90n, returnId: 31n, amount: 70, residual: 40, refundIds: [121n] }
  await submitSalesStep(4n, { ...step, stage: "refund", credits: [credit] }, { ...payment, creditId: "90", ref: "Refund" })
  assert.deepEqual(calls[6].body, { kind: "refund", sequence: 3, refundSequence: 2, balance: 40, creditId: "90",
    amount: 28, journalId: "5", dateMicros: Date.parse(date) * 1000, reference: "Refund" })
  await submitSalesStep(4n, { ...step, stage: "exchange", returnSequence: 2, returnId: 41n, returnLineId: 61n,
    returnPickingId: 45n, returnQuantity: 2, exchange: { name: "Tea", revision: 789, orderRevision: 123,
      productId: 47n, uomId: 8n, priceUnit: 10, total: 20 } }, { quantity: "3", confirm: "true" })
  assert.ok(calls[7].url.endsWith("/api/accounting/reviewed-sales/4/24"))
  assert.deepEqual(calls[7].body, { kind: "exchange", sequence: 2, returnId: "41", pickingId: "45", lineId: "61",
    revision: 789, orderRevision: 123, quantity: 2, productId: "47", uomId: "8", priceUnit: 10, total: 20 })
})
