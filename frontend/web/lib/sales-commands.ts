import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { apiFetch } from "@lumiere/query-hooks/http"
import { checkShares, deliveryQuantities, invoiceSelection, selectedRefund, type SalesProgress } from "./sales-continuation"
import { toCreatePaymentParamsFromManualForm } from "@lumiere/erp-shared/accounting-create-params"
import { confirmReturnOrderCommand, createCreditNoteFromReturnOrderCommand, confirmSaleOrderCommand, createInvoiceFromSaleOrderCommand } from "@lumiere/query-hooks/hooks/sales"
import { confirmStockPickingCommand, assignStockPickingCommand, validateStockPickingCommand } from "@lumiere/query-hooks/hooks/inventory"
import { postInvoiceCommand } from "@lumiere/query-hooks/hooks/accounting/moves"
import { createAccountPaymentCommand, postAccountPaymentCommand, registerPaymentOnInvoiceCommand } from "@lumiere/query-hooks/hooks/accounting/payments"
import { toCreateInvoiceFromSaleOrderParams } from "./sales-create-params"

export function recordId(value: unknown) {
  const id = parseStrictU64(value)
  if (!id) throw new Error("A valid record ID is required.")
  return id
}

export async function submitSalesStep(company: bigint, step: SalesProgress, values: Record<string, string>) {
  async function submit(request: object) {
    const response = await apiFetch(`/api/accounting/reviewed-sales/${company}/${step.orderId}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
    })
    if (!response.ok) throw new Error("The Sales step was not confirmed. Check the linked records and refresh.")
  }
  switch (step.stage) {
    case "confirm": return confirmSaleOrderCommand(company, step.orderId)
    case "prepare": return confirmStockPickingCommand(company, recordId(step.pickingId))
    case "reserve": return assignStockPickingCommand(company, recordId(step.pickingId))
    case "deliver": return submit({
      kind: "delivery", pickingId: String(recordId(step.pickingId)), revision: step.pickingRevision,
      moves: deliveryQuantities(step, values).map(({ moveId, quantityDone }, index) => {
        const { lineId, revision, quantity, recorded } = step.shipment[index]
        return { id: String(moveId), lineId: String(lineId), revision, demand: quantity, recorded, quantity: quantityDone }
      }),
    })
    case "startReturn": return submit({ kind: "return", sequence: (step.returnSequence ?? 0) + 1, lineId: String(recordId(values.lineId)),
      quantity: Number(values.quantity), reason: values.reason.trim() })
    case "confirmReturn": return confirmReturnOrderCommand(company, recordId(step.returnId))
    case "prepareReturn": return confirmStockPickingCommand(company, recordId(step.returnPickingId))
    case "reserveReturn": return assignStockPickingCommand(company, recordId(step.returnPickingId))
    case "receiveReturn": return validateStockPickingCommand(company, recordId(step.returnPickingId))
    case "exchange": {
      if (!step.exchange || !step.returnSequence) throw new Error("Review the received return and replacement terms first.")
      const { revision, orderRevision, productId, uomId, priceUnit, total } = step.exchange
      return submit({
        kind: "exchange", sequence: step.returnSequence, returnId: String(recordId(step.returnId)),
        revision, orderRevision, pickingId: String(recordId(step.returnPickingId)), lineId: String(recordId(step.returnLineId)),
        productId: String(productId), uomId: String(uomId), quantity: step.returnQuantity, priceUnit, total,
      })
    }
    case "bank": return submit({
      kind: "bank", sequence: step.collectionSequence, balances: step.balances,
      amount: step.balance, lineId: String(recordId(values.bankLineId)),
    })
    case "credit":
    case "invoice": {
      const params = toCreateInvoiceFromSaleOrderParams(values, { partnerInvoiceId: step.partnerId })
      if (!params) throw new Error("Choose a sales journal, income account and receivable account.")
      if (step.stage === "credit") return createCreditNoteFromReturnOrderCommand(company, {
        returnOrderId: recordId(step.returnId), params,
      })
      return createInvoiceFromSaleOrderCommand({
        orderId: step.orderId,
        params: { ...params, metadata: JSON.stringify({ salesBilling: invoiceSelection(step, values).baseline }) },
      })
    }
    case "postCredit":
    case "postInvoice": return postInvoiceCommand({
      moveId: recordId(step.stage === "postCredit" ? step.creditId : step.invoiceId), cogsAccountId: recordId(values.cogsAccountId), inventoryAccountId: recordId(values.inventoryAccountId),
    })
    case "combined":
    case "refund":
    case "deposit":
    case "receive": {
      const refund = step.stage === "refund" ? selectedRefund(step, values) : undefined
      const params = toCreatePaymentParamsFromManualForm({
        date: values.date, ref: values.ref, journalId: values.journalId, partnerId: step.partnerId,
        currencyId: step.currencyId, amount: refund?.amount ?? Number(values.amount), paymentType: refund ? "OutBound" : "InBound", partnerType: "Customer",
      }, company)
      if (!params?.date || !params.ref) throw new Error("Enter the date, journal and receipt reference.")
      const details = { amount: params.amount, journalId: String(params.journalId), dateMicros: Number(params.date.microsSinceUnixEpoch), reference: params.ref }
      if (refund) {
        const { credit, refundSequence } = refund
        return submit({ kind: "refund", sequence: credit.sequence, creditId: String(credit.creditId),
          refundSequence, balance: credit.residual, ...details })
      }
      if (step.stage === "combined") {
        checkShares(step.orders ?? [], params.amount)
        return submit({ kind: "combined", orders: step.orders, ...details })
      }
      if (step.stage === "deposit" || !step.paymentSequence) return submit({
        kind: "collection", sequence: step.collectionSequence, balances: step.balances, ...details, deposit: step.stage === "deposit",
      })
      const invoiceId = recordId(step.invoiceId)
      const suffix = step.paymentSequence === 1 ? "" : `:${step.paymentSequence}`
      return createAccountPaymentCommand({ ...params, idempotencyKey: `sales-invoice:${invoiceId}${suffix}` })
    }
    case "reconcileRefund": return registerPaymentOnInvoiceCommand({
      paymentId: recordId(step.paymentId), invoiceIds: [recordId(step.refundCredit?.creditId)], isBill: false,
    })
    case "postRefund":
    case "postPayment": return postAccountPaymentCommand(recordId(step.paymentId))
    case "reconcile": return registerPaymentOnInvoiceCommand({
      paymentId: recordId(step.paymentId), invoiceIds: step.allocationIds ?? [recordId(step.invoiceId)], isBill: false,
    })
    default: throw new Error("No action is available.")
  }
}
