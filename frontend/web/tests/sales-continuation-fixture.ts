import { readSalesProgress, reviewCombinedOrders, type ReadRecord, type Share, type SalesRow, type SalesProgress } from "../lib/sales-continuation"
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
    orderLine: [61], pickingIds: [], invoiceIds: [], writeDate: { microsSinceUnixEpoch: 123 } }
  const line: SalesRow = { ...tenant, id: 61, orderId: 24, productId: 47, productUom: 8, productUomQty: quantity,
    priceUnit: price, discount: 0, qtyDelivered: 0, qtyInvoiced: 0, qtyToInvoice: 0, productType: "product", taxId: [] }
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
  const previous: {rma: SalesRow; returned: SalesRow; transferBack: SalesRow; inbound: SalesRow; credit: SalesRow}[] = []
  const refunds = new Map<number, SalesRow[]>()
  const exchanges = new Map<number, { order: SalesRow; item: SalesRow }>()
  const secondary: SalesRow = { ...order, id: 28, state: "Sale", invoiceIds: [75] }
  const secondaryInvoice: SalesRow = { ...invoice, id: 75, saleOrderId: 28, state: "posted", amountTotal: 50, amountResidual: 50 }
  const secondaryPayments: SalesRow[] = []
  let rma: SalesRow | null = null
  let credit: SalesRow | null = null
  const returned: SalesRow = { ...tenant, id: 32, returnOrderId: 31, saleOrderLineId: 61, productId: 47, productUom: 8,
    priceUnit: price, toRefund: true }
  const transferBack: SalesRow = { ...tenant, id: 35, saleId: 24, isReturn: true, pickingCode: "incoming", state: "draft" }
  const inbound: SalesRow = { ...move, id: 36, pickingId: 35 }
  const readRecord: ReadRecord = async (resource, id, sequence = 1, refundSequence = 1) => {
    if (resource === "sale-orders" && id === 24n) return { data: order, relations: { lines: [line] } }
    if (resource === "sale-orders" && id === 28n) return { data: secondary }
    if (resource === "collections" && id === 28n) return { data: secondaryPayments[sequence - 1] ?? null }
    if (resource === "collections") return { data: payments.filter(p => p.target === "order")[sequence - 1] ?? null }
    if (resource === "returns") return { data: previous[sequence - 1]?.rma ?? (sequence === previous.length + 1 ? rma : null) }
    if (resource === "exchanges" && id === 24n) return { data: exchanges.get(sequence)?.order ?? null }
    if (resource === "sale-orders") {
      const replacement = [...exchanges.values()].find(record => String(record.order.id) === String(id))
      if (replacement) return { data: replacement.order, relations: { lines: [replacement.item] } }
    }
    if (resource === "refunds") return { data: refunds.get(sequence)?.[refundSequence - 1] ?? null }
    for (const prior of previous) {
      if (resource === "return-orders" && Number(id) === prior.rma.id) return { data: prior.rma, relations: { lines: [prior.returned] } }
      if (resource === "stock-pickings" && Number(id) === prior.transferBack.id) return { data: prior.transferBack, relations: { moves: [prior.inbound] } }
      if (resource === "account-moves" && Number(id) === prior.credit.id) return { data: prior.credit }
    }
    if (resource === "return-orders" && Number(id) === rma?.id) return { data: rma, relations: { lines: [returned] } }
    if (resource === "stock-pickings" && Number(id) === transferBack.id) return { data: transferBack, relations: { moves: [inbound] } }
    if (resource === "account-moves" && Number(id) === credit?.id) return { data: credit }
    if (resource === "stock-pickings") {
      const index = Number(id) - 15
      return { data: pickings[index] ?? null, relations: { moves: [moves[index]] } }
    }
    if (resource === "sales-invoice-results" && id === 24n) return { data: invoices[sequence - 1] ?? null }
    if (resource === "account-moves" && id === 75n) return { data: secondaryInvoice }
    if (resource === "account-moves" && id === 71n) return { data: invoice }
    if (resource === "sales-payment-results") {
      return { data: payments.filter(p => p.target === Number(id))[sequence - 1] ?? null }
    }
    throw new Error("Unrelated record")
  }
  const read = () => readSalesProgress({ organizationId: 7n, companyId: 4n }, draft, readRecord)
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
        const qty = fields.percentage ? Number(line.qtyToInvoice) * Number(fields.percentage) / 100 : Number(fields["invoice-61"] ?? line.qtyToInvoice)
        const value = qty * Number(line.priceUnit)
        const next = invoices.length ? { ...invoice, id: 71 + invoices.length } : invoice
        invoices.push(Object.assign(next, { state: "draft", amountTotal: value, amountResidual: value, paymentState: "NotPaid" }))
        line.qtyInvoiced = Number(line.qtyInvoiced) + qty
        line.qtyToInvoice = Number(line.qtyToInvoice) - qty
        order.invoiceIds = invoices.map(row => row.id)
        return
      }
      case "postInvoice": bill.state = "posted"; return
      case "combined":
        payments.push({ ...payment, target: "order", id: 82 + payments.length, orders: step.orders, amount: Number(fields.amount),
          state: "NotPaid", reconciledInvoiceIds: [], ref: fields.ref })
        secondaryPayments.push(payments.at(-1)!)
        return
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
        const parts = receipt.orders as Share[] | undefined
        for (const part of parts ?? [{ orderId: "24", amount: Number(receipt.amount) }]) {
          let amount = part.amount ?? Number(receipt.amount)
          for (const row of part.orderId === "24" ? invoices : [secondaryInvoice]) {
            const used = Math.min(amount, Number(row.amountResidual))
            if (!used) continue
            amount = Number((amount - used).toFixed(6))
            row.amountResidual = Number((Number(row.amountResidual) - used).toFixed(6))
            row.paymentState = row.amountResidual ? "Partial" : "Paid"
            ;(receipt.reconciledInvoiceIds as unknown[]).push(row.id)
          }
        }
        return
      }
      case "startReturn": {
        if (rma && credit) previous.push({rma, credit, returned: {...returned}, transferBack: {...transferBack}, inbound: {...inbound}})
        const offset = previous.length * 10
        rma = { ...tenant, id: 31 + offset, saleOrderId: 24, partnerId: 5, lineIds: [32 + offset], state: "draft", returnReason: fields.reason }
        Object.assign(returned, { id: 32 + offset, returnOrderId: rma.id })
        Object.assign(transferBack, { id: 35 + offset, state: "draft" })
        Object.assign(inbound, { id: 36 + offset, pickingId: transferBack.id, state: "draft", quantityDone: 0 })
        returned.productUomQty = inbound.productUomQty = Number(fields.quantity)
        return
      }
      case "confirmReturn": Object.assign(rma!, { state: "confirmed", pickingId: transferBack.id }); return
      case "prepareReturn": transferBack.state = "confirmed"; return
      case "reserveReturn": transferBack.state = "assigned"; return
      case "receiveReturn":
        rma!.state = "received"
        rma!.writeDate = { microsSinceUnixEpoch: 789 }
        transferBack.state = inbound.state = "done"
        inbound.quantityDone = returned.productUomQty
        line.qtyDelivered = Number(line.qtyDelivered) - Number(returned.productUomQty)
        return
      case "exchange": {
        const n = step.returnSequence!
        if (exchanges.has(n)) throw new Error("Duplicate replacement")
        const id = 100 + n
        exchanges.set(n, {
          order: { ...order, id, orderLine: [200 + n], originSoId: order.id, origin: `exchange:RMA/${rma!.id}`,
            state: "Draft", amountTotal: step.exchange!.total, amountPaid: 0, invoiceIds: [], pickingIds: [] },
          item: { ...line, id: 200 + n, orderId: id, productUomQty: returned.productUomQty, qtyDelivered: 0, qtyInvoiced: 0 },
        })
        throw new Error("Response lost")
      }
      case "credit":
        credit = { ...invoice, id: 90 + previous.length, moveType: "OutRefund", state: "draft", amountResidual: Number(inbound.quantityDone) * price, amountTotal: Number(inbound.quantityDone) * price }
        Object.assign(rma!, { creditMoveId: credit.id, state: "refunded" })
        return
      case "postCredit": credit!.state = "posted"; return
      case "refund": {
        const c = step.credits!.find(item => String(item.creditId) === fields.creditId)!
        const prior = refunds.get(c.sequence) ?? []
        prior.push({ ...payment, id: 120 + c.sequence + prior.length * 64, paymentType: "OutBound", amount: Number(fields.amount ?? c.residual),
          creditId: String(c.creditId), refundSequence: prior.length + 1, balance: c.residual,
          reconciledInvoiceIds: [], state: "NotPaid", ref: fields.ref })
        refunds.set(c.sequence, prior)
        return
      }
      case "postRefund": refunds.get(step.refundCredit!.sequence)!.at(-1)!.state = "Paid"; return
      case "reconcileRefund": {
        const c = step.refundCredit!
        const refund = refunds.get(c.sequence)!.at(-1)!
        refund.reconciledInvoiceIds = [Number(c.creditId)]
        const target = previous[c.sequence - 1]?.credit ?? credit!
        target.amountResidual = Number((Number(target.amountResidual) - Number(refund.amount)).toFixed(6))
        return
      }
      default: throw new Error("Unexpected write")
    }
  }
  const previewOrders = (current: SalesProgress, input: string) => reviewCombinedOrders({ organizationId: 7n, companyId: 4n }, current, input, readRecord)
  return { previewOrders, secondary, secondaryInvoice, secondaryPayments, refunds, exchanges, draft, order, line, picking, move, invoice, payment, calls, read, write, pickings, moves, invoices, payments }
}
