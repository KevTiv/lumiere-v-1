/**
 * Accounts-receivable half of order-to-cash: posted invoice → payment → reconciliation.
 * AP bills reuse the same primitives (`isBill` on `register_payment_on_invoice`).
 *
 * Presentation gates only; the reducers remain the authority for state, period, permission and
 * three-way match.
 */

import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"
import type { WorkflowAction, WorkflowExecuteContext } from "../core/action"
import { recordRef } from "../core/record-ref"
import type { WorkflowResult } from "../core/result"
import { normalizedTag, rowId } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"

export const invoiceWorkflow = defineWorkflow({
  id: "accounting.invoice",
  resource: "account_move",
  module: "accounting",
})

export const paymentWorkflow = defineWorkflow({
  id: "accounting.payment",
  resource: "account_payment",
  module: "accounting",
})

/** Posting also settles the linked sale order's invoice state, so Sales converges with it. */
export const POST_INVOICE_AFFECTS = ["account-moves", "account-move-lines", "sale-orders"] as const

export const POST_PAYMENT_AFFECTS = ["account-payments", "account-moves", "account-move-lines"] as const

/** Applying a payment moves residual/payment state on the invoice, so moves and payments both refresh. */
export const RECONCILE_PAYMENT_AFFECTS = [
  "account-payments",
  "account-moves",
  "account-move-lines",
  "sale-orders",
] as const

const INVOICE_LIKE = new Set(["outinvoice", "ininvoice", "outrefund", "inrefund"])

/** Customer/vendor invoice and refund documents (matches the `MoveType` variants). */
export function isInvoiceLikeMoveType(moveType: unknown): boolean {
  return INVOICE_LIKE.has(normalizedTag(moveType))
}

/** A draft invoice/refund; other draft entries post through `post_account_move`. */
export function isInvoicePostable(row: RowValueMap): boolean {
  const state = accountMoveState.decode(row.state)
  return (
    isInvoiceLikeMoveType(firstNonNullKey(row, "moveType", "move_type")) &&
    state.kind === "known" && state.id === "Draft"
  )
}

/**
 * `post_invoice` has no approval hand-off: an accepted post leaves the same move `Posted`.
 * Anything else (missing, still draft) is unconfirmed. Posting is where the customer is asked
 * to pay, so the user stays on the invoice.
 */
export function observePostedInvoice(moveId: string, moves: readonly RowValueMap[]): ObservedTransition {
  const move = moves.find((row) => rowId(row) === moveId)
  const state = accountMoveState.decode(move?.state)
  if (state.kind !== "known" || state.id !== "Posted") return {}
  return { outcome: "applied", next: recordRef(invoiceWorkflow.resource, moveId, invoiceWorkflow.module) }
}

/** `PaymentState::NotPaid` is a payment that has not been posted yet. */
export function isPaymentPostable(row: RowValueMap): boolean {
  return normalizedTag(firstNonNullKey(row, "state")) === "notpaid"
}

/** Only a posted payment (`PaymentState::Paid`) can be applied to invoices. */
export function isPaymentRegistrable(row: RowValueMap): boolean {
  return normalizedTag(firstNonNullKey(row, "state")) === "paid"
}

/** `register_payment_on_invoice` records every applied invoice (or bill) on the payment. */
export const isPaymentReconciledWith =
  (invoiceIds: readonly (string | number | bigint)[], isBill: boolean) =>
  (row: RowValueMap): boolean => {
    const value = isBill
      ? firstNonNullKey(row, "reconciledBillIds", "reconciled_bill_ids")
      : firstNonNullKey(row, "reconciledInvoiceIds", "reconciled_invoice_ids")
    if (invoiceIds.length === 0 || !Array.isArray(value)) return false
    const reconciled = new Set(value.map(String))
    return invoiceIds.every((id) => reconciled.has(String(id)))
  }

export function postInvoiceAction(options: {
  label: string
  execute(moveId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, string> {
  return {
    id: "accounting.invoice.post",
    label: options.label,
    kind: "immediate",
    canPresent: isInvoicePostable,
    prepare: rowId,
    execute: options.execute,
  }
}

export function postPaymentAction(options: {
  label: string
  execute(paymentId: string, context?: WorkflowExecuteContext): Promise<WorkflowResult>
}): WorkflowAction<RowValueMap, string> {
  return {
    id: "accounting.payment.post",
    label: options.label,
    kind: "immediate",
    canPresent: isPaymentPostable,
    prepare: rowId,
    execute: options.execute,
  }
}
