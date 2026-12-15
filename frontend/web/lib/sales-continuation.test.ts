import assert from "node:assert/strict"
import test from "node:test"
import { advanceSales, checkShares, combinedTotal, salesCommands, type SalesStage } from "./sales-continuation"
import { salesScenario } from "../tests/sales-continuation-fixture"

test("each command uses the exact receipt and a fresh permission check, including a lost payment response", async () => {
  const { read, write, calls, invoice, payment } = salesScenario()
  const path = ["confirm", "prepare", "reserve", "deliver", "invoice", "postInvoice", "receive", "postPayment", "reconcile"] as const
  for (const stage of path) {
    const [, resource, action] = salesCommands[stage]
    const current = await read()
    assert.equal(current.stage, stage)
    await assert.rejects(advanceSales(current, read, () => false, write), /permission/)
    const values = { "quantity-25": "2", amount: "40", ref: "Deposit" }
    await advanceSales(current, read, (r, a) => r === resource && a === action, step => write(step, values), values)
    await assert.rejects(advanceSales(current, read, () => true, write), /changed/)
  }
  assert.deepEqual(calls, path)
  assert.equal((await read()).stage, "settled")
  payment.reconciledInvoiceIds = [44]
  await assert.rejects(read())
  payment.reconciledInvoiceIds = [71]
  invoice.amountResidual = 1
  await assert.rejects(read())
})

test("a native approval wait or an unchanged record never advances the next command", async () => {
  const { order, calls, read, write } = salesScenario()
  await assert.rejects(advanceSales(await read(), read, () => true, async () => {}), /unconfirmed/)
  const waiting = await advanceSales(await read(), read, () => true, async () => { order.state = "ToApprove" })
  assert.equal(waiting.stage, "approval")
  await assert.rejects(advanceSales(waiting, read, () => true, write))
  assert.deepEqual(calls, [])
})

test("mismatched and incomplete links stop the workflow before a write", async () => {
  const scenario = salesScenario()
  const { draft, order, line, picking, move, invoice, payment, read, write } = scenario
  async function invalid(row: object, changes: Record<string, unknown>[]) {
    const original = { ...row }
    for (const change of changes) {
      Object.assign(row, change)
      await assert.rejects(read())
      Object.assign(row, original)
    }
  }
  const next = async (stage: SalesStage) => {
    const current = await read()
    assert.equal(current.stage, stage)
    await write(current).catch(() => { assert.equal(stage, "receive") })
  }
  await invalid(draft, [{ status: "pending" }, { companyId: 5 }, { executionRecordId: 999 }])
  await invalid(order, [{ companyId: 6 }, { partnerId: 1 }, { clientOrderRef: "unrelated" }, { amountTotal: 45 }, { orderLine: [1, 61] }])
  await invalid(line, [{ discount: 1 }, { priceUnit: 30 }, { productUomQty: 3 }, { orderId: 9 }])
  await next("confirm")
  await invalid(order, [{ pickingIds: [] }, { pickingIds: [15, 16] }])
  await invalid(picking, [{ saleId: 9 }, { isReturn: true }, { organizationId: 11 }])
  await invalid(move, [{ quantityDone: 1 }, { saleLineId: 99 }, { productId: 1 }])
  await next("prepare")
  await next("reserve")
  await next("deliver")
  await next("invoice")
  await invalid(invoice, [{ saleOrderId: 19 }, { moveType: "OutRefund" }, { amountTotal: 39 }])
  await next("postInvoice")
  await next("receive")
  await invalid(payment, [{ paymentType: "OutBound" }, { currencyId: 3 }, { partnerId: 6 }, { reconciledInvoiceIds: [71] }])
})

test("resubmitting an unresolved turn recovers its UUID without storing customer data", async () => {
  const { orderTurn } = await import("./order-turn")
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const submit = (turn: string, scope = "actor-a", retry = false) => orderTurn(scope, "customer Rosa", turn, retry, storage)
  const first = await submit("one")
  assert.equal((await submit("two")).id, first.id)
  assert.equal((await submit("three", "actor-b")).id, "three")
  assert.equal(JSON.stringify([...data]).includes("Rosa"), false)
  first.finish()
  assert.equal((await submit("four")).id, "four")
  const retry = await submit("one", "actor-a", true)
  retry.finish()
  assert.equal((await submit("five")).id, "four")
})

test("ten units ship 6 + 4, invoices settle through three independently recovered receipts", async () => {
  const { read, write, calls, invoices, payments, pickings, order } = salesScenario(true)
  async function run(stage: SalesStage, values: Record<string, string> = {}) {
    const current = await read()
    assert.equal(current.stage, stage)
    const result = await advanceSales(current, read, () => true, async step => {
      await write(step, values)
      throw new Error("Response lost")
    }, values)
    await assert.rejects(advanceSales(current, read, () => true, write, values), /changed|unconfirmed/)
    return result
  }
  await run("confirm")
  for (const [index, amounts] of [[25, 35], [40]].entries()) {
    await run("prepare")
    const delivery = await run("reserve")
    const fields = { [`quantity-${25 + index}`]: index === 0 ? "6" : "4" }
    if (!index) {
      await assert.rejects(advanceSales(delivery, read, r => r !== "stock_move", write, fields), /permission/)
      for (const resource of ["stock_move", "stock_picking"]) {
        await assert.rejects(advanceSales(delivery, read, (r, action) => r !== resource || action !== "create",
          async () => assert.fail("A denied backorder must never be submitted"), fields), /backorder requires permission/)
      }
      for (const quantity of ["0", "-1", "11", "1e2"]) {
        await assert.rejects(advanceSales(delivery, read, () => true, write, { "quantity-25": quantity }), /above zero/)
      }
    }
    const bill = await run("deliver", fields)
    assert.deepEqual(bill.billing, { companyId: "4", orderId: "24", pickingIds: ["15", "16"],
      invoiceIds: index ? ["71"] : [], lines: [["61", index ? 4 : 6]] })
    pickings[1].backorderId = 99
    await assert.rejects(read())
    pickings[1].backorderId = 15
    await run("invoice")
    await run("postInvoice")
    for (const [n, amount] of amounts.entries()) {
      const current = await read()
      assert.equal(current.balance, index ? 40 : n ? 35 : 60)
      assert.equal(current.paymentSequence, n + 1)
      await assert.rejects(advanceSales(current, read, () => true, write, { amount: "61", ref: "bad" }), /above zero/)
      await run("receive", { amount: String(amount), ref: `Deposit ${amount}` })
      await run("postPayment")
      await run("reconcile")
    }
  }
  const done = await read()
  assert.equal(done.stage, "settled")
  assert.equal(done.received, 100)
  assert.deepEqual(invoices.map(i => [i.amountTotal, i.amountResidual]), [[60, 0], [40, 0]])
  assert.deepEqual(payments.map(p => p.amount), [25, 35, 40])
  assert.equal(calls.length, 20)
  order.invoiceIds = [72, 71]
  await assert.rejects(read())
  order.invoiceIds = [71, 72]
  payments[0].target = 72
  await assert.rejects(read())
})

test("an interrupted short shipment must be reviewed again with the saved quantity", async () => {
  const { read, write, move } = salesScenario(true)
  for (let i = 0; i < 3; i++) await write(await read())
  const original = await read()
  await assert.rejects(advanceSales(original, read, () => true, async () => {
    move.quantityDone = 6
    throw new Error("Interrupted")
  }, { "quantity-25": "6" }), /Interrupted/)
  const saved = await read()
  assert.equal(saved.shipment[0].recorded, 6)
  await assert.rejects(advanceSales(original, read, () => true, write, { "quantity-25": "10" }), /changed/)
  await assert.rejects(advanceSales(saved, read, () => true, write, { "quantity-25": "10" }), /recorded quantity/)
})

test("order-based services skip Inventory and recover an exact decimal balance after a partial payment", async () => {
  const { read, write, draft, line, order, payment } = salesScenario()
  Object.assign(draft.salesReview!, { invoicePolicy: "order", total: 0.3 })
  draft.salesReview!.lines[0].price = 0.15
  Object.assign(line, { productType: "service", priceUnit: 0.15, qtyToInvoice: 2 })
  Object.assign(order, { state: "Sale", invoicePolicy: "order", amountTotal: 0.3 })
  const bill = await read()
  assert.equal(bill.stage, "invoice")
  assert.equal(bill.due, 0.3)
  await write(bill)
  await write(await read())
  const receipt = { amount: "0.1", ref: "first" }
  await assert.rejects(write(await read(), receipt), /Response lost/)
  await write(await read())
  await write(await read())
  assert.equal((await read()).balance, 0.2)
  const rest = { amount: "0.2", ref: "second" }
  await advanceSales(await read(), read, () => true, step => write(step, rest), rest)
  await write(await read())
  await write(await read())
  assert.equal((await read()).stage, "settled")
  payment.reconciledBillIds = [71]
  await assert.rejects(read())
})

test("a late receipt for a different amount cannot confirm the operator's request", async () => {
  const { read, write } = salesScenario()
  for (let i = 0; i < 6; i++) await write(await read())
  await assert.rejects(advanceSales(await read(), read, () => true, async step => {
    await write(step, { amount: "30", ref: "different" }).catch(() => undefined)
  }, { amount: "10", ref: "requested" }), /unconfirmed/)
})

test("a deposit, custom split, cross-invoice receipt, statement match and credit survive fresh reads", async () => {
  const { read, write, payments, invoices } = salesScenario(true)
  async function submit(stage: keyof typeof salesCommands, values: Record<string, string> = {}) {
    const current = await read()
    assert.ok(stage === current.stage || current.alternatives?.includes(stage), `${current.stage} cannot run ${stage}`)
    return advanceSales({ ...current, stage }, read, () => true, step => write(step, values), values)
  }
  await submit("confirm")
  await submit("deposit", { amount: "10", ref: "Advance" })
  await submit("postPayment")
  for (const stage of ["prepare", "reserve", "deliver"] as const) await submit(stage, { "quantity-25": "10" })
  await assert.rejects(submit("invoice", { "invoice-61": "11" }), /at most/)
  await assert.rejects(submit("invoice", { "invoice-61": "0" }), /at least one/)
  await submit("invoice", { "invoice-61": "3" })
  await submit("postInvoice")
  await submit("reconcile")
  await submit("invoice")
  await submit("postInvoice")
  assert.deepEqual((await read()).balances, [["71", 20], ["72", 70]])
  await submit("receive", { amount: "80", ref: "Combined" })
  assert.deepEqual((await submit("postPayment")).allocationIds, [71n, 72n])
  await submit("reconcile")
  assert.deepEqual(invoices.map(i => i.amountResidual), [0, 10])
  await submit("bank", { bankLineId: "77" })
  assert.equal((await read()).bankSettled, true)
  const bank = payments[2].bankLine as Record<string, unknown>
  bank.isReconciled = false
  await assert.rejects(read())
  bank.isReconciled = true
  payments[1].reconciledInvoiceIds = [72, 71]
  await assert.rejects(read())
  payments[1].reconciledInvoiceIds = [71, 72]
  await submit("startReturn", { lineId: "61", quantity: "2", reason: "Damaged" })
  for (const stage of ["confirmReturn", "prepareReturn", "reserveReturn", "receiveReturn", "credit", "postCredit"] as const) await submit(stage)
  assert.equal((await read()).stage, "credited")
  assert.equal((await read()).creditValue, 20)
})

test("a received return permits one reviewed exchange draft, recovered by its receipt before a separate credit", async () => {
  const { read, write, order, calls, exchanges } = salesScenario()
  for (let i = 0; i < 6; i++) await write(await read())
  await write({ ...await read(), stage: "bank" }, { bankLineId: "77" })
  await write({ ...await read(), stage: "startReturn" }, { lineId: "61", quantity: "1", reason: "Damaged" })
  for (const stage of ["confirmReturn", "prepareReturn", "reserveReturn", "receiveReturn"]) {
    const before = await read()
    assert.equal(before.stage, stage)
    assert.ok(!before.alternatives?.includes("exchange"))
    await write(before)
  }
  const review = { ...await read(), stage: "exchange" as const }
  assert.deepEqual(review.exchange, { name: "Tea", productId: 47n, uomId: 8n, priceUnit: 20, total: 20,
    revision: 789, orderRevision: 123 })
  await assert.rejects(advanceSales(review, read, (_, op) => op === "read", write), /permission/)
  order.writeDate = 456
  await assert.rejects(advanceSales(review, read, () => true, write), /changed/)
  order.writeDate = { microsSinceUnixEpoch: 123 }
  await assert.rejects(advanceSales(review, read, () => true, async () => {}), /unconfirmed/)
  const next = await advanceSales(review, read, () => true, write)
  assert.equal(next.stage, "credit")
  assert.equal(next.creditId, undefined)
  assert.deepEqual(next.replacements, [{ orderId: 101n, returnId: 31n, state: "draft", total: 20 }])
  assert.ok(!next.alternatives?.includes("exchange"))
  await assert.rejects(advanceSales(review, read, () => true, write), /changed/)
  assert.equal(calls.filter(s => s === "exchange").length, 1)
  const replacement = exchanges.get(1)!
  for (const [row, changes] of [
    [replacement.order, [{ originSoId: 25 }, { origin: "exchange:RMA/32" }, { companyId: 5 }, { partnerId: 8 },
      { amountTotal: 0 }, { amountPaid: 20 }, { pickingIds: [15] }, { invoiceIds: [71] }]],
    [replacement.item, [{ orderId: 24 }, { productUomQty: 2 }, { productId: 4 }, { priceUnit: 21 }, { taxId: [2] }]],
  ] as const) {
    const original = { ...row }
    for (const change of changes) {
      Object.assign(row, change)
      await assert.rejects(read())
      Object.assign(row, original)
    }
  }
  await advanceSales(next, read, () => true, write)
  const credited = await advanceSales(await read(), read, () => true, write)
  assert.deepEqual(credited.replacements, next.replacements)
  assert.equal(credited.creditValue, 20)
  assert.equal(credited.stage, "credited")
  assert.equal(replacement.order.state, "Draft")
  assert.equal(replacement.order.amountPaid, 0)
})

test("a posted deposit waits until enough invoices exist to allocate it once", async () => {
  const { read, write } = salesScenario(true)
  await write(await read())
  await assert.rejects(write({ ...await read(), stage: "deposit" }, { amount: "50" }), /Response lost/)
  for (const stage of ["postPayment", "prepare", "reserve", "deliver", "invoice", "postInvoice", "invoice", "postInvoice"]) {
    const step = await read()
    assert.equal(step.stage, stage)
    await write(step, step.invoiceIds.length ? {} : { "invoice-61": "3" })
  }
  const pending = await read()
  assert.equal(pending.stage, "reconcile")
  assert.deepEqual(pending.allocationIds, [71n, 72n])
})

test("each separate statement settlement uses a fresh bank line and payment", async () => {
  const { read, write, payments } = salesScenario(true)
  for (let i = 0; i < 4; i++) await write(await read())
  for (const [index, bankLineId] of ["81", "82"].entries()) {
    await write({ ...await read(), stage: "invoice" }, { "invoice-61": index ? "7" : "3" })
    await write(await read())
    const values = { bankLineId }
    const result = await advanceSales({ ...await read(), stage: "bank" }, read, () => true, step => write(step, values), values)
    assert.equal(result.bankLineId, BigInt(bankLineId))
    assert.equal(result.bankSettled, true)
  }
  assert.equal(payments.length, 2)
  assert.equal((await read()).stage, "settled")
})

test("a bank line awaiting approval must retain its exact payment and cannot be replaced", async () => {
  const { read, write, payments, invoice } = salesScenario()
  for (let i = 0; i < 6; i++) await write(await read())
  const values = { bankLineId: "81" }
  const pending = await advanceSales({ ...await read(), stage: "bank" }, read, () => true, async step => {
    await write(step, values)
    Object.assign(payments[0].bankLine as object, { isReconciled: false, amountResidual: 40 })
    Object.assign(payments[0], { state: "NotPaid", reconciledInvoiceIds: [] })
    Object.assign(invoice, { amountResidual: 40, paymentState: "NotPaid" })
  }, values)
  assert.equal(pending.stage, "bank")
  assert.equal(pending.paymentId, 82n)
  await assert.rejects(advanceSales(pending, read, () => true, write, { bankLineId: "99" }), /line changed/)
  await assert.rejects(advanceSales(pending, read, () => true, async () => {}, values), /unconfirmed/)
  const result = await advanceSales(pending, read, () => true, async () => {
    Object.assign(payments[0].bankLine as object, { isReconciled: true, amountResidual: 0 })
    Object.assign(payments[0], { state: "Paid", reconciledInvoiceIds: [71] })
    Object.assign(invoice, { amountResidual: 0, paymentState: "Paid" })
  }, values)
  assert.equal(result.stage, "settled")
  assert.deepEqual(result.paymentIds, [82n])
})

test("percentage billing, cross-order readback, repeat returns and outbound refunds use exact links", async () => {
  const { read, write, previewOrders, secondary, invoices, payments, refunds } = salesScenario(true)
  async function submit(stage: keyof typeof salesCommands, values: Record<string, string> = {}) {
    const current = await read()
    const orders = stage === "combined" ? await previewOrders(current, "28") : current.orders
    return advanceSales({ ...current, stage, orders }, read, () => true, step => write(step, values), values)
  }
  for (const stage of ["confirm", "prepare", "reserve", "deliver"] as const) await submit(stage, { "quantity-25": "10" })
  for (const percentage of ["0", "100.01", "-1", "3.141"]) await assert.rejects(submit("invoice", { percentage }))
  await assert.rejects(submit("invoice", { percentage: "25", "invoice-61": "3" }))
  await submit("invoice", { percentage: "25" })
  await submit("postInvoice")
  await submit("invoice", { percentage: "100" })
  await submit("postInvoice")
  assert.deepEqual(invoices.map(i => i.amountTotal), [25, 75])
  const open = await read()
  for (const ids of ["24", "28,28", "99"]) await assert.rejects(previewOrders(open, ids))
  secondary.partnerId = 99
  await assert.rejects(previewOrders(open, "28"))
  secondary.partnerId = 5
  await assert.rejects(submit("combined", { amount: "149", ref: "wrong total" }))
  await submit("combined", { amount: "150", ref: "two orders" })
  assert.deepEqual((await submit("postPayment")).allocationIds, [71n, 72n, 75n])
  assert.equal((await submit("reconcile")).received, 100)
  payments[0].reconciledInvoiceIds = [71, 72]
  await assert.rejects(read())
  payments[0].reconciledInvoiceIds = [71, 72, 75]
  for (const quantity of ["2", "8"]) {
    if (quantity === "8") await assert.rejects(submit("startReturn", { lineId: "61", quantity: "9", reason: "Over" }))
    await submit("startReturn", { lineId: "61", quantity, reason: "Defective" })
    for (const stage of ["confirmReturn", "prepareReturn", "reserveReturn", "receiveReturn", "credit", "postCredit"] as const) await submit(stage)
  }
  const done = await read()
  assert.deepEqual(done.credits?.map(c => c.amount), [20, 80])
  assert.deepEqual(done.returnable, [])
  await assert.rejects(submit("refund", { creditId: "999", ref: "Not ours" }))
  await submit("refund", { creditId: "90", ref: "payout" })
  await submit("postRefund")
  await submit("reconcileRefund")
  await assert.rejects(submit("refund", { creditId: "90", ref: "duplicate" }))
  assert.deepEqual((await read()).credits?.map(c => c.residual), [0, 80])
  for (const amount of ["", "0", "-1", "80.01", "0.0000001"]) {
    await assert.rejects(submit("refund", { creditId: "91", ref: "invalid", amount }))
  }
  const before = await read()
  await assert.rejects(submit("refund", { creditId: "91", ref: " payout ", amount: "32" }), /new refund reference/)
  await submit("refund", { creditId: "91", ref: "part one", amount: "32.15" })
  assert.equal((await submit("postRefund")).paymentAmount, 32.15)
  const partial = await submit("reconcileRefund")
  assert.equal(partial.credits?.[1].residual, 47.85)
  assert.deepEqual(partial.alternatives, ["refund"])
  await assert.rejects(advanceSales({ ...before, stage: "refund" }, read, () => true, write,
    { creditId: "91", ref: "stale", amount: "1" }), /changed/)
  await assert.rejects(submit("refund", { creditId: "91", ref: "excess", amount: "47.86" }))
  const last = { creditId: "91", ref: "part two", amount: "47.85" }
  const confirmed = await advanceSales({ ...partial, stage: "refund" }, read, () => true, async step => {
    await write(step, last)
    throw new Error("Response lost")
  }, last)
  assert.deepEqual(confirmed.refundCredit?.refundIds, [122n, 186n])
  assert.equal(confirmed.paymentAmount, 47.85)
  await submit("postRefund")
  assert.deepEqual((await submit("reconcileRefund")).alternatives, [])
  const second = refunds.get(2)![1]
  for (const change of [{ id: 122 }, { creditId: "90" }, { balance: 80 }, { amount: 47.84 }, { refundSequence: 1 },
    { ref: "part one" }, { reconciledInvoiceIds: [90] }]) {
    const saved = { ...second }
    Object.assign(second, change)
    await assert.rejects(read())
    Object.assign(second, saved)
  }
  refunds.get(1)![0].paymentType = "InBound"
  await assert.rejects(read())
})

test("partial cross-order payments retain snapshots and replay later independent and combined receipts", async () => {
  const { read, write, invoices, payments, secondaryInvoice, secondaryPayments, previewOrders, calls } = salesScenario(true)
  for (let i = 0; i < 4; i++) await write(await read())
  await write(await read(), { percentage: "25" })
  await write(await read())
  await write({ ...await read(), stage: "invoice" })
  await write(await read())
  const open = await read()
  const orders = await previewOrders(open, "28")
  const first = [{ ...orders[0], amount: 20.25 }, { ...orders[1], amount: 10.1 }]
  assert.equal(combinedTotal(first), 30.35)
  assert.deepEqual(checkShares(first, 30.35), [71n, 75n])
  const amount = String(combinedTotal(first))
  const values = { amount, ref: "Two-part payment" }
  const attempted = calls.length
  for (const invalid of [
    { ...first[0], amount: 0 }, { ...first[0], amount: 100.01 }, { ...first[0], amount: 1.0000001 },
    { ...first[0], sequence: 2 }, { ...first[0], balances: first[0].balances.slice(0, 1) },
  ]) {
    const orders = [invalid, first[1]]
    await assert.rejects(advanceSales({ ...open, stage: "combined", orders }, read, () => true, write,
      { ...values, amount: String(combinedTotal(orders)) }))
  }
  assert.equal(calls.length, attempted)
  const pending = await advanceSales({ ...open, stage: "combined", orders: first }, read, () => true, async step => {
    await write(step, values)
    throw new Error("Response lost")
  }, values)
  assert.equal(pending.paymentAmount, 30.35)
  assert.equal(pending.share, 20.25)
  assert.deepEqual(pending.allocationIds, [71n, 75n])
  assert.deepEqual(pending.orders?.[0].balances, [["71", 25], ["72", 75]])
  const posted = await advanceSales(pending, read, () => true, write)
  await assert.rejects(advanceSales(posted, read, () => true, async step => {
    // Matching this order's residual is insufficient if the linked share changed.
    payments[0].orders = [first[0], { ...first[1], amount: 10 }]
    payments[0].amount = 30.25
    await write(step)
  }), /unconfirmed/)
  payments[0].orders = first
  payments[0].amount = 30.35
  payments[0].reconciledInvoiceIds = []
  Object.assign(invoices[0], { amountResidual: 25, paymentState: "NotPaid" })
  Object.assign(secondaryInvoice, { amountResidual: 50, paymentState: "NotPaid" })
  const partial = await advanceSales(posted, read, () => true, write)
  assert.equal(partial.received, 20.25)
  assert.equal(partial.collectionSequence, 2)
  assert.deepEqual(invoices.map(i => i.amountResidual), [4.75, 75])
  assert.equal(secondaryInvoice.amountResidual, 39.9)
  payments[0].reconciledInvoiceIds = [71, 72, 75]
  await assert.rejects(read())
  payments[0].reconciledInvoiceIds = [71, 75]
  secondaryInvoice.amountResidual = 34.9
  await assert.rejects(read())
  secondaryPayments.push({ ...payments[0], id: 201, orders: undefined, amount: 5, ref: "Order 28 only", reconciledInvoiceIds: [75] })
  const next = await read()
  const remaining = await previewOrders(next, "28")
  assert.deepEqual(remaining, [
    { orderId: "24", sequence: 2, balances: [["71", 4.75], ["72", 75]] },
    { orderId: "28", sequence: 3, balances: [["75", 34.9]] },
  ])
  const final = { amount: "114.65", ref: "Balance" }
  const second = await advanceSales({ ...next, stage: "combined", orders: remaining }, read, () => true,
    step => write(step, final), final)
  assert.deepEqual(second.allocationIds, [71n, 72n, 75n])
  const result = await advanceSales(await advanceSales(second, read, () => true, write), read, () => true, write)
  assert.equal(result.stage, "settled")
  assert.deepEqual(result.paymentIds, [82n, 83n])
  assert.equal(secondaryInvoice.amountResidual, 0)
  secondaryPayments[1].amount = 4
  await assert.rejects(read())
})
