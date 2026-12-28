import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { saleOrderState as saleState, type SaleOrderStateId } from "@lumiere/erp-shared/state-registry"
import { recordAction, type WorkflowAction, type WorkflowExecuteContext } from "../core/action"
import { singleAddedId } from "../core/effect-delta"
import { recordRef } from "../core/record-ref"
import type { WorkflowResult } from "../core/result"
import { rowId, variantTag } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"
import { invoiceWorkflow } from "../accounting/invoice-to-payment"
import { pickingWorkflow } from "../inventory/fulfillment"

export const saleOrderWorkflow = defineWorkflow({
  id: "sales.order",
  resource: "sale_order",
  module: "sales",
})

/** Everything `confirm_sales_order` can change: the order, its lines, and the pickings it spawns. */
export const CONFIRM_SALE_ORDER_AFFECTS = [
  "sale-orders",
  "sale-orders-to-approve",
  "sale-order-lines",
  "picking-batches",
  "stock-pickings",
  "stock-moves",
] as const

export function saleOrderState(row: RowValueMap): SaleOrderStateId | "" {
  const state = saleState.decode(firstNonNullKey(row, "state"))
  return state.kind === "known" ? state.id : ""
}

/** Presentation gate only: the reducer re-validates state, credit, approval and permission. */
export function isSaleOrderConfirmable(row: RowValueMap): boolean {
  const state = saleOrderState(row)
  return state === "Draft" || state === "Sent"
}

export function isSaleOrderConfirmed(row: RowValueMap): boolean {
  const state = saleOrderState(row)
  return state === "Sale" || state === "Done"
}

export function isSaleOrderQuotation(row: RowValueMap): boolean {
  const state = saleOrderState(row)
  return state === "ToApprove" || state === "Draft" || state === "Sent"
}

/**
 * Resolve the canonical result of a confirm from post-command reads.
 *
 * `confirm_sales_order` returns success without changing state when it hands the order to an
 * approval task, so an unchanged order means approval is pending, not that nothing happened.
 */
export function observeConfirmedOrder(
  orderId: string,
  orders: readonly RowValueMap[],
  pickings: readonly RowValueMap[],
  approvalTask?: ReturnType<typeof recordRef>,
): ObservedTransition {
  const order = orders.find((row) => rowId(row) === orderId)
  if (!order || !saleOrderState(order)) return {}
  const orderRef = recordRef(saleOrderWorkflow.resource, orderId, saleOrderWorkflow.module)

  if (!isSaleOrderConfirmed(order)) {
    return approvalTask
      ? { outcome: "approval_pending", createdRecords: [approvalTask], next: orderRef }
      : {}
  }

  const deliveries = pickings
    .filter((row) => {
      const saleId = firstNonNullKey(row, "saleId", "sale_id")
      const isReturn = Boolean(firstNonNullKey(row, "isReturn", "is_return"))
      return saleId != null && String(saleId) === orderId && !isReturn
    })
    .map((row) => recordRef(pickingWorkflow.resource, rowId(row), pickingWorkflow.module, saleOrderWorkflow.module))

  return {
    outcome: "applied",
    createdRecords: deliveries.length > 0 ? deliveries : undefined,
    // Confirmation is an in-place transition on the canonical sale order.
    // Fulfillment is one-to-many, so no child picking is privileged as "the" result.
    next: orderRef,
  }
}

export function confirmSaleOrderAction(options: {
  label: string
  execute(orderId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, string> {
  return {
    id: "sales.order.confirm",
    label: options.label,
    kind: "immediate",
    canPresent: isSaleOrderConfirmable,
    prepare: rowId,
    execute: options.execute,
  }
}

/** `send_sale_order_quotation` marks a Draft order as Sent (status change only). */
export const SEND_SALE_ORDER_QUOTATION_AFFECTS = ["sale-orders", "sale-orders-to-approve"] as const

/** `accept_sale_order_quotation` records the signature on the order; the state stays Sent. */
export const ACCEPT_SALE_ORDER_QUOTATION_AFFECTS = ["sale-orders"] as const

/**
 * Everything `cancel_sale_order` changes: the order and its lines, the open deliveries it
 * cancels (with their moves and released reservations) and the commissions it reverses.
 */
export const CANCEL_SALE_ORDER_AFFECTS = [
  "sale-orders",
  "sale-orders-to-approve",
  "sale-order-lines",
  "sale-commissions",
  "sale-commissions-pending",
  "stock-pickings",
  "stock-moves",
  "stock-quants",
] as const

/** Presentation gates only: the reducers re-validate state, lines, expiry, lock and permission. */
export const isSaleOrderSendable = (row: RowValueMap): boolean => saleOrderState(row) === "Draft"

export const isSaleOrderSent = (row: RowValueMap): boolean => saleOrderState(row) === "Sent"
export const isSaleOrderAcceptable = isSaleOrderSent
export const isSaleOrderCancelled = (row: RowValueMap): boolean => saleOrderState(row) === "Cancelled"

/**
 * Only recognized, open states. An invoiced order is still presented: the reducer
 * refuses it and the surface explains that a return and credit note is the path instead.
 */
export const isSaleOrderCancellable = (row: RowValueMap): boolean =>
  isSaleOrderQuotation(row) || saleOrderState(row) === "Sale"

/** Marks a draft quotation as sent (status change only; no email is dispatched). */
export function sendSaleOrderQuotationAction(options: {
  label: string
  execute(orderId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, string> {
  return recordAction("sales.order.send-quotation", "immediate", isSaleOrderSendable, options)
}

export function cancelSaleOrderAction(options: {
  label: string
  execute(orderId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, string> {
  return recordAction("sales.order.cancel", "destructive", isSaleOrderCancellable, options)
}

export interface AcceptSaleOrderQuotationInput {
  orderId: string
  signedBy: string
  signature?: string | null
}

/** Form-backed: the surface collects who accepted (and optionally a signature) before dispatching. */
export function acceptSaleOrderQuotationAction(options: {
  label: string
  execute(input: AcceptSaleOrderQuotationInput, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, AcceptSaleOrderQuotationInput> {
  return {
    id: "sales.order.accept-quotation",
    label: options.label,
    kind: "form",
    canPresent: isSaleOrderAcceptable,
    execute: options.execute,
  }
}

/** `compute_so_totals` rewrites the order's amounts from its lines. */
export const COMPUTE_SALE_ORDER_TOTALS_AFFECTS = ["sale-orders", "sale-order-lines"] as const

/** `lock_sale_order` / `unlock_sale_order` only flip the order's `is_locked` flag. */
export const SALE_ORDER_LOCK_AFFECTS = ["sale-orders"] as const

/** `update_sale_order` edits header fields and can re-price lines (pricelist, warehouse). */
export const UPDATE_SALE_ORDER_AFFECTS = ["sale-orders", "sale-order-lines"] as const

/** `accept_sale_order_quotation` records the signer and signing time on the order itself. */
export const isQuotationSignedBy =
  (signedBy: string) =>
  (row: RowValueMap): boolean =>
    String(firstNonNullKey(row, "signedBy", "signed_by") ?? "") === signedBy.trim() &&
    firstNonNullKey(row, "signedOn", "signed_on") != null

export const isSaleOrderLocked = (row: RowValueMap): boolean =>
  Boolean(firstNonNullKey(row, "isLocked", "is_locked"))

/** Totals can be recomputed for any order that has not been cancelled. */
export const isSaleOrderTotalsComputable = (row: RowValueMap): boolean => {
  const state = saleOrderState(row)
  return state !== "" && state !== "Cancelled"
}

/** A locked order is offered unlock instead; finished or cancelled orders cannot be locked. */
export const isSaleOrderLockable = (row: RowValueMap): boolean =>
  !isSaleOrderLocked(row) && isSaleOrderCancellable(row)

export const isSaleOrderUnlockable = (row: RowValueMap): boolean =>
  saleOrderState(row) !== "" && isSaleOrderLocked(row)

/** Header edits are open to unlocked quotations (Draft or Sent). */
export const isSaleOrderEditable = (row: RowValueMap): boolean =>
  isSaleOrderConfirmable(row) && !isSaleOrderLocked(row)

interface OrderRecordActionOptions {
  label: string
  execute(orderId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}

export const computeSaleOrderTotalsAction = (o: OrderRecordActionOptions) =>
  recordAction("sales.order.compute-totals", "immediate", isSaleOrderTotalsComputable, o)

export const lockSaleOrderAction = (o: OrderRecordActionOptions) =>
  recordAction("sales.order.lock", "immediate", isSaleOrderLockable, o)

export const unlockSaleOrderAction = (o: OrderRecordActionOptions) =>
  recordAction("sales.order.unlock", "immediate", isSaleOrderUnlockable, o)

export interface UpdateSaleOrderInput<TParams> {
  orderId: string
  params: TParams
}

/** Form-backed: the surface collects the header fields, then dispatches the changed params. */
export function updateSaleOrderAction<TParams>(options: {
  label: string
  execute(input: UpdateSaleOrderInput<TParams>, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, UpdateSaleOrderInput<TParams>> {
  return {
    id: "sales.order.update",
    label: options.label,
    kind: "form",
    canPresent: isSaleOrderEditable,
    execute: options.execute,
  }
}

/** Everything `create_invoice_from_sale_order` changes: the order's invoicing state and the new draft move. */
export const CREATE_INVOICE_FROM_SALE_ORDER_AFFECTS = [
  "sale-orders",
  "sale-order-lines",
  "account-moves",
  "account-move-lines",
] as const

/**
 * Presentation gate only: a confirmed order that is not fully invoiced. Whether anything is
 * deliverable/invoiceable yet is decided by the reducer from delivered quantities.
 */
export function isSaleOrderInvoiceable(row: RowValueMap): boolean {
  if (!isSaleOrderConfirmed(row)) return false
  return variantTag(firstNonNullKey(row, "invoiceStatus", "invoice_status")) !== "Invoiced"
}

/** Canonical order-owned invoice relation, normalized for pre/post effect comparison. */
export function saleOrderInvoiceIds(orderId: string, orders: readonly RowValueMap[]): string[] | undefined {
  const order = orders.find((row) => rowId(row) === orderId)
  if (!order) return undefined
  const ids = firstNonNullKey(order, "invoiceIds", "invoice_ids")
  return Array.isArray(ids) ? ids.map(String) : []
}

/**
 * The reducer appends the new move to the order's `invoice_ids`. The caller snapshots that
 * relation before dispatch; the invoice is the one new id after readback, never the last entry.
 */
export function observeCreatedInvoice(
  orderId: string,
  invoiceIdsBefore: readonly string[],
  orders: readonly RowValueMap[],
): ObservedTransition {
  const created = singleAddedId(invoiceIdsBefore, saleOrderInvoiceIds(orderId, orders))
  if (!created) return {}
  const invoice = recordRef(invoiceWorkflow.resource, created, invoiceWorkflow.module, saleOrderWorkflow.module)
  return { outcome: "applied", createdRecords: [invoice], next: invoice }
}

export interface CreateInvoiceFromSaleOrderInput<TParams> {
  orderId: string
  params: TParams
}

/** Form-backed: the surface collects journal/accounts, then dispatches the collected params. */
export function createInvoiceFromSaleOrderAction<TParams>(options: {
  label: string
  execute(input: CreateInvoiceFromSaleOrderInput<TParams>, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, CreateInvoiceFromSaleOrderInput<TParams>> {
  return {
    id: "sales.order.create-invoice",
    label: options.label,
    kind: "form",
    canPresent: isSaleOrderInvoiceable,
    execute: options.execute,
  }
}
