import { readSalesProgress, type SalesRow, type SalesProgress } from "../lib/sales-continuation"
import type { AiActionDraftPayload } from "@lumiere/query-hooks/hooks/ai-action-drafts"

export function salesScenario(split = false) {
  const quantity = split ? 10 : 2
  const price = split ? 10 : 20
  const total = quantity * price
  const tenant = { organizationId: 7, companyId: 4 }
  const draft: AiActionDraftPayload = {
    draftId: 3, companyId: 4, reviewLocked: true, elevated: true, reducerName: "create_sale_order",
    status: "approved", executionRecordId: 24, executedAt: "2026-03-01T10:00:00Z",
    summary: "Quotation", confidence: 1, warnings: [],
    paramsJson: { partnerId: 5, clientOrderRef: "QUOTE-204", pricelistId: 6, warehouseId: 9, orderLines: [{ productId: 47, uomId: 8, quantity }] },
    salesReview: { currencyId: 1, total, invoicePolicy: "delivery", customer: "Demo", lines: [{ name: "Tea", quantity, price }] },
  }
  const order: SalesRow = { ...tenant, id: 24, clientOrderRef: "QUOTE-204", partnerId: 5, partnerInvoiceId: 5, partnerShippingId: 5,
    currencyId: 1, state: "Draft", isLocked: false, amountTotal: total, invoicePolicy: "delivery", pricelistId: 6, warehouseId: 9,
    orderLine: [61], pickingIds: [], invoiceIds: [] }
  const line: SalesRow = { ...tenant, id: 61, orderId: 24, productId: 47, productUom: 8, productUomQty: quantity,
    priceUnit: price, discount: 0, qtyDelivered: 0, qtyInvoiced: 0, qtyToInvoice: 0, productType: "product" }
  const picking: SalesRow = { ...tenant, id: 15, updatedAt: { microsSinceUnixEpoch: 123 }, saleId: 24, isReturn: false, pickingCode: "outgoing", backorderIds: [], state: "draft" }
  const move: SalesRow = { ...tenant, id: 25, writeDate: { microsSinceUnixEpoch: 456 }, pickingId: 15, saleLineId: 61, productId: 47, productUom: 8, productUomQty: quantity, quantityDone: 0 }
  const invoice: SalesRow = { ...tenant, id: 71, saleOrderId: 24, partnerId: 5, currencyId: 1,
    moveType: { tag: "OutInvoice" }, state: "Draft", amountTotal: 40, amountResidual: 40, paymentState: "NotPaid" }
  const payment: SalesRow = { ...tenant, id: 82, partnerType: "Customer", partnerId: 5, currencyId: 1, amount: 40,
    paymentType: "InBound", state: "NotPaid", reconciledInvoiceIds: [], reconciledBillIds: [] }
  const calls: string[] = []
  const pickings = [picking]
  const moves = [move]
  const invoices: SalesRow[] = []
  const payments: SalesRow[] = []
  let rma: SalesRow | null = null
  let credit: SalesRow | null = null
  const returned: SalesRow = { ...tenant, id: 32, returnOrderId: 31, saleOrderLineId: 61, productId: 47, productUom: 8,
    priceUnit: price, toRefund: true }
  const transferBack: SalesRow = { ...tenant, id: 35, saleId: 24, isReturn: true, pickingCode: "incoming", state: "draft" }
  const inbound: SalesRow = { ...move, id: 36, pickingId: 35 }
  const read = () => readSalesProgress({ organizationId: 7n, companyId: 4n }, draft, async (resource, id, sequence = 1) => {
    if (resource === "sale-orders" && id === 24n) return { data: order, relations: { lines: [line] } }
    if (resource === "collections") return { data: payments.filter(p => p.target === "order")[sequence - 1] ?? null }
    if (resource === "returns") return { data: rma }
    if (resource === "return-orders" && id === 31n) return { data: rma, relations: { lines: [returned] } }
    if (resource === "stock-pickings" && id === 35n) return { data: transferBack, relations: { moves: [inbound] } }
    if (resource === "account-moves" && id === 90n) return { data: credit }
    if (resource === "stock-pickings") {
      const index = Number(id) - 15
      return { data: pickings[index] ?? null, relations: { moves: [moves[index]] } }
    }
    if (resource === "sales-invoice-results" && id === 24n) return { data: invoices[sequence - 1] ?? null }
    if (resource === "account-moves" && id === 71n) return { data: invoice }
    if (resource === "sales-payment-results") {
      return { data: payments.filter(p => p.target === Number(id))[sequence - 1] ?? null }
    }
    throw new Error("Unrelated record")
  })
  async function write(step: SalesProgress, fields: Record<string, string> = {}) {
    calls.push(step.stage)
    const transfer = pickings.at(-1)!
    const active = moves.at(-1)!
    const bill = invoices.at(-1)!
    const receipt = payments.at(-1)!
    switch (step.stage) {
      case "confirm": order.state = "Sale"; order.pickingIds = [15]; return
      case "prepare": transfer.state = "confirmed"; return
      case "reserve": transfer.state = "assigned"; active.state = "assigned"; return
      case "deliver": {
        const done = Number(fields[`quantity-${active.id}`] ?? active.productUomQty)
        const remaining = Number(active.productUomQty) - done
        Object.assign(active, { state: "done", quantityDone: done, productUomQty: done })
        transfer.state = "done"
        line.qtyDelivered = Number(line.qtyDelivered) + done
        line.qtyToInvoice = done
        if (remaining > 0) {
          const id = 15 + pickings.length
          transfer.backorderIds = [id]
          pickings.push({ ...picking, id, state: "draft", backorderId: transfer.id, backorderIds: [] })
          moves.push({ ...move, id: id + 10, pickingId: id, quantityDone: 0, productUomQty: remaining, state: "draft" })
          order.pickingIds = pickings.map(p => p.id)
        }
        return
      }
      case "invoice": {
        const qty = Number(fields["invoice-61"] ?? line.qtyToInvoice)
        const value = qty * Number(line.priceUnit)
        const next = invoices.length ? { ...invoice, id: 71 + invoices.length } : invoice
        invoices.push(Object.assign(next, { state: "draft", amountTotal: value, amountResidual: value, paymentState: "NotPaid" }))
        line.qtyInvoiced = Number(line.qtyInvoiced) + qty
        line.qtyToInvoice = Number(line.qtyToInvoice) - qty
        order.invoiceIds = invoices.map(row => row.id)
        return
      }
      case "postInvoice": bill.state = "posted"; return
      case "deposit":
      case "receive": {
        const next = payments.length ? { ...payment, id: 82 + payments.length } : payment
        payments.push(Object.assign(next, { target: step.paymentSequence ? bill.id : "order", amount: Number(fields.amount ?? bill.amountResidual),
          state: "NotPaid", reconciledInvoiceIds: [], ref: fields.ref ?? "Deposit" }))
        throw new Error("Response lost")
      }
      case "postPayment": receipt.state = "Paid"; return
      case "bank": {
        const bankLine = { id: Number(fields.bankLineId), organizationId: 7, amount: step.balance, amountResidual: 0,
          isReconciled: true, paymentIds: [82 + payments.length] }
        payments.push({ ...payment, id: 82 + payments.length, bankLine, amount: step.balance, target: "order",
          state: "Paid", reconciledInvoiceIds: step.balances!.map(([id]) => Number(id)) })
        for (const invoice of invoices) Object.assign(invoice, { amountResidual: 0, paymentState: "Paid" })
        return
      }
      case "reconcile": {
        let amount = Number(receipt.amount)
        for (const row of invoices) {
          const used = Math.min(amount, Number(row.amountResidual))
          if (!used) continue
          amount -= used
          row.amountResidual = Number(row.amountResidual) - used
          if (Math.abs(Number(row.amountResidual)) < 1e-9) row.amountResidual = 0
          row.paymentState = row.amountResidual ? "Partial" : "Paid"
          ;(receipt.reconciledInvoiceIds as unknown[]).push(row.id)
        }
        return
      }
      case "startReturn":
        rma = { ...tenant, id: 31, saleOrderId: 24, partnerId: 5, lineIds: [32], state: "draft", returnReason: fields.reason }
        returned.productUomQty = inbound.productUomQty = Number(fields.quantity)
        return
      case "confirmReturn": Object.assign(rma!, { state: "confirmed", pickingId: 35 }); return
      case "prepareReturn": transferBack.state = "confirmed"; return
      case "reserveReturn": transferBack.state = "assigned"; return
      case "receiveReturn":
        rma!.state = "received"
        transferBack.state = inbound.state = "done"
        inbound.quantityDone = returned.productUomQty
        line.qtyDelivered = Number(line.qtyDelivered) - Number(returned.productUomQty)
        return
      case "credit":
        credit = { ...invoice, id: 90, moveType: "OutRefund", state: "draft", amountTotal: Number(inbound.quantityDone) * price }
        Object.assign(rma!, { creditMoveId: 90, state: "refunded" })
        return
      case "postCredit": credit!.state = "posted"; return
      default: throw new Error("Unexpected write")
    }
  }
  return { draft, order, line, picking, move, invoice, payment, calls, read, write, pickings, moves, invoices, payments }
}
