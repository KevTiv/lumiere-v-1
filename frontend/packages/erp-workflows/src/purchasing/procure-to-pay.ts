/**
 * Procure-to-pay: requisition / RFQ → purchase order → receipt → vendor bill. Payment reuses the
 * accounting invoice/payment workflow (a vendor bill is an `account_move`).
 *
 * Presentation gates only; the reducers re-validate state, permission, approval and quantities
 * (mirrors `purchase_orders.rs` / `sourcing.rs`).
 */

import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"
import {
  purchaseInvoiceStatus,
  purchaseOrderLineState,
  purchaseOrderState,
  purchaseRequisitionState,
} from "@lumiere/erp-shared/state-registry"
import { recordAction, type ExecuteAction, type WorkflowAction } from "../core/action"
import { singleAddedId } from "../core/effect-delta"
import { WorkflowError } from "../core/errors"
import { recordRef } from "../core/record-ref"
import { rowId } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"
import { invoiceWorkflow } from "../accounting/invoice-to-payment"
import { pickingWorkflow } from "../inventory/fulfillment"

export const purchaseRequisitionWorkflow = defineWorkflow({
  id: "purchasing.requisition",
  resource: "purchase_requisition",
  module: "purchasing",
})

export const purchaseOrderWorkflow = defineWorkflow({
  id: "purchasing.order",
  resource: "purchase_order",
  module: "purchasing",
})

export const REQUISITION_TRANSITION_AFFECTS = ["purchase-requisitions"] as const
export const CONVERT_REQUISITION_AFFECTS = [
  "purchase-requisitions",
  "purchase-orders",
  "purchase-orders-to-approve",
  "purchase-order-lines",
] as const
export const AWARD_RFQ_BID_AFFECTS = [
  "purchase-rfqs",
  "purchase-rfq-bids",
  "purchase-orders",
  "purchase-order-lines",
] as const
export const SEND_PURCHASE_ORDER_AFFECTS = ["purchase-orders", "purchase-orders-to-approve"] as const
/** Confirming spawns the inbound receipt picking and its moves. */
export const CONFIRM_PURCHASE_ORDER_AFFECTS = [
  "purchase-orders",
  "purchase-orders-to-approve",
  "purchase-order-lines",
  "stock-pickings",
  "stock-moves",
] as const
export const CANCEL_PURCHASE_ORDER_AFFECTS = ["purchase-orders", "purchase-orders-to-approve"] as const
/** Receiving validates the receipt picking: stock, the line's received quantity and the PO's receipt/match state move. */
export const RECEIVE_PO_LINE_AFFECTS = [
  "purchase-orders",
  "purchase-orders-partial-receipt",
  "purchase-order-lines",
  "purchase-order-lines-over-billed",
  "stock-pickings",
  "stock-moves",
  "stock-quants",
] as const
/** The bill is a draft `account_move`; it also moves the PO's invoiced quantities and match state. */
export const CREATE_BILL_FROM_PURCHASE_ORDER_AFFECTS = [
  "purchase-orders",
  "purchase-order-lines",
  "purchase-order-lines-over-billed",
  "account-moves",
  "account-move-lines",
] as const

// ── Requisition: Draft → InProgress → Approved → (PO), Closed/Cancelled terminal ──

export const isRequisitionSubmittable = (row: RowValueMap) => purchaseRequisitionState.id(row.state) === "Draft"
export const isRequisitionApprovable = (row: RowValueMap) => purchaseRequisitionState.id(row.state) === "InProgress"
export const isRequisitionConvertible = (row: RowValueMap) => purchaseRequisitionState.id(row.state) === "Approved"
export function isRequisitionClosable(row: RowValueMap): boolean {
  const state = purchaseRequisitionState.id(row.state)
  return state === "Draft" || state === "Sent" || state === "InProgress" || state === "Approved"
}
export const isRequisitionCancellable = isRequisitionClosable

// ── Purchase order: Draft → Sent → Purchase (confirmed) → Done, Cancelled terminal ──

export const isPurchaseOrderSendable = (row: RowValueMap) => purchaseOrderState.id(row.state) === "Draft"
export function isPurchaseOrderConfirmable(row: RowValueMap): boolean {
  const state = purchaseOrderState.id(row.state)
  return state === "Draft" || state === "Sent" || state === "ToApprove"
}
export function isPurchaseOrderOpen(row: RowValueMap): boolean {
  const state = purchaseOrderState.id(row.state)
  return state === "Draft" || state === "Sent" || state === "ToApprove" || state === "Purchase"
}
export const isPurchaseOrderCancellable = isPurchaseOrderOpen
export function isPurchaseOrderConfirmed(row: RowValueMap): boolean {
  const state = purchaseOrderState.id(row.state)
  return state === "Purchase" || state === "Done"
}

/**
 * A confirmed order that is not fully billed. Whether anything received is still unbilled is
 * decided by the reducer from line quantities.
 */
export function isPurchaseOrderBillable(row: RowValueMap): boolean {
  if (!isPurchaseOrderConfirmed(row)) return false
  const status = purchaseInvoiceStatus.id(firstNonNullKey(row, "invoiceStatus", "invoice_status"))
  return status === "No" || status === "Partial"
}

/** Quantity still open to receive on a purchase order line. */
export function purchaseLineOpenQty(row: RowValueMap): number {
  const ordered = Number(firstNonNullKey(row, "productQty", "product_qty") ?? 0)
  const received = Number(firstNonNullKey(row, "qtyReceived", "qty_received") ?? 0)
  return Math.max(0, ordered - received)
}

/** Confirming a PO can leave existing lines in Draft. Legacy lines can be Confirmed. */
export function isOpenPurchaseLineState(value: unknown): boolean {
  const state = purchaseOrderLineState.id(value)
  return state === "Draft" || state === "Confirmed"
}

/**
 * Whether a purchase order line can be received.
 *
 * Receiving requires open quantity, a non-terminal line state, and — whenever `orderState` /
 * `order_state` is present on the row — a confirmed parent purchase order (`Purchase` or `Done`,
 * never `Draft`, `Sent`, `ToApprove`, or `Cancelled`). Prefer `isPurchaseLineReceivableForOrder`
 * whenever the parent order record is available.
 */
export function isPurchaseLineReceivable(row: RowValueMap): boolean {
  if (purchaseLineOpenQty(row) <= 0) return false
  // Older quantity projections omit state. Reject any invalid or terminal projected state.
  if ("state" in row && !isOpenPurchaseLineState(row.state)) return false
  if ("orderState" in row || "order_state" in row) {
    return isPurchaseOrderConfirmed({ state: firstNonNullKey(row, "orderState", "order_state") })
  }
  return true
}

/**
 * Whether a purchase order line of `order` can be received.
 * Requires the parent order to be confirmed (`Purchase` or `Done` — never `Draft`, `Sent`,
 * `ToApprove`, or `Cancelled`), a non-terminal line state, and remaining open quantity.
 */
export function isPurchaseLineReceivableForOrder(
  line: RowValueMap,
  order: RowValueMap,
): boolean {
  return isPurchaseOrderConfirmed(order) && isPurchaseLineReceivable({ ...line, orderState: order.state })
}

/** Whether a purchase order is confirmed and has at least one line with remaining receivable quantity. */
export function isPurchaseOrderReceivable(
  order: RowValueMap,
  lines: readonly RowValueMap[],
): boolean {
  return (
    isPurchaseOrderConfirmed(order) &&
    lines.some((line) => isPurchaseLineReceivableForOrder(line, order))
  )
}

/** RFQ bids are awarded only while `submitted`; the RFQ itself must not be awarded/cancelled. */
export const isRfqBidAwardable = (row: RowValueMap) => String(firstNonNullKey(row, "state") ?? "") === "submitted"

// ── Readback ────────────────────────────────────────────────────────────────────

function idList(row: RowValueMap, ...keys: string[]): string[] {
  const value = firstNonNullKey(row, ...keys)
  return Array.isArray(value) ? value.map((id) => String(id)) : []
}

const findRow = (rows: readonly RowValueMap[], id: string) => rows.find((row) => rowId(row) === id)

const orderRef = (id: string | number | bigint, context?: string) =>
  recordRef(purchaseOrderWorkflow.resource, id, purchaseOrderWorkflow.module, context)

/** Sending goes through the approval gate: an order still in Draft was handed to an approval task. */
export function observeSentPurchaseOrder(orderId: string, orders: readonly RowValueMap[]): ObservedTransition {
  const order = findRow(orders, orderId)
  if (!order) return {}
  const state = purchaseOrderState.id(order.state)
  if (state === "Draft") return { outcome: "approval_pending", next: orderRef(orderId) }
  return state === "Sent" ? { outcome: "applied" } : {}
}

/**
 * `confirm_purchase_order` returns success without changing state when it hands the order to an
 * approval task. A confirmed order links the receipt pickings it spawned; the user stays on the
 * order, where receiving and billing continue.
 */
export function observeConfirmedPurchaseOrder(orderId: string, orders: readonly RowValueMap[]): ObservedTransition {
  const order = findRow(orders, orderId)
  if (!order) return {}
  if (isPurchaseOrderConfirmable(order)) return { outcome: "approval_pending", next: orderRef(orderId) }
  if (!isPurchaseOrderConfirmed(order)) return {}
  const receipts = idList(order, "pickingIds", "picking_ids").map((id) =>
    recordRef(pickingWorkflow.resource, id, pickingWorkflow.module, purchaseOrderWorkflow.module),
  )
  return {
    outcome: "applied",
    createdRecords: receipts.length > 0 ? receipts : undefined,
    next: orderRef(orderId),
  }
}

/** Canonical requisition-owned PO relation, normalized for pre/post effect comparison. */
export function requisitionPurchaseIds(
  requisitionId: string,
  requisitions: readonly RowValueMap[],
): string[] | undefined {
  const requisition = findRow(requisitions, requisitionId)
  return requisition ? idList(requisition, "purchaseIds", "purchase_ids") : undefined
}

/**
 * The reducer appends each new PO to the requisition's `purchase_ids`. The caller snapshots that
 * relation before dispatch; the PO is the one new id after readback, never the last entry.
 */
export function observeConvertedRequisition(
  requisitionId: string,
  purchaseIdsBefore: readonly string[],
  requisitions: readonly RowValueMap[],
): ObservedTransition {
  const created = singleAddedId(purchaseIdsBefore, requisitionPurchaseIds(requisitionId, requisitions))
  if (!created) return {}
  const order = orderRef(created)
  return { outcome: "applied", createdRecords: [order], next: order }
}

/**
 * The RFQ an awarded PO came from. `award_purchase_rfq_bid` stamps both the projected
 * `origin` relation and `metadata.rfq_id`; conflicting stamps are unresolved.
 */
export function poSourceRfqId(order: RowValueMap): string | undefined {
  const origin = firstNonNullKey(order, "origin")
  const originMatch = typeof origin === "string" ? /^rfq:([0-9]+)$/.exec(origin) : null
  const originRfqId = originMatch?.[1]

  const metadata = firstNonNullKey(order, "metadata")
  let metadataRfqId: string | undefined
  if (typeof metadata === "string") {
    try {
      const id = (JSON.parse(metadata) as { rfq_id?: unknown }).rfq_id
      if (typeof id === "string" || typeof id === "number" || typeof id === "bigint") {
        metadataRfqId = String(id)
      }
    } catch {
      // The projected origin remains authoritative when metadata is not readable.
    }
  }

  if (originRfqId && metadataRfqId && originRfqId !== metadataRfqId) return undefined
  return originRfqId ?? metadataRfqId
}

/**
 * An RFQ is awarded once: `award_purchase_rfq_bid` records the PO it created on the RFQ's own
 * `purchase_order_id`. The award is confirmed only when that exact RFQ reads back awarded and the
 * PO it names exists and carries the same strict RFQ source stamp.
 */
export function observeAwardedRfq(
  rfqId: string,
  rfqs: readonly RowValueMap[],
  orders: readonly RowValueMap[],
): ObservedTransition {
  const rfq = findRow(rfqs, rfqId)
  if (!rfq || String(firstNonNullKey(rfq, "state") ?? "") !== "awarded") return {}
  const poId = firstNonNullKey(rfq, "purchaseOrderId", "purchase_order_id")
  if (poId == null) return {}
  const order = findRow(orders, String(poId))
  if (!order || poSourceRfqId(order) !== rfqId) return {}
  const ref = orderRef(String(poId))
  return { outcome: "applied", createdRecords: [ref], next: ref }
}

/** Canonical PO-owned bill relation, normalized for pre/post effect comparison. */
export function purchaseOrderInvoiceIds(
  orderId: string,
  orders: readonly RowValueMap[],
): string[] | undefined {
  const order = findRow(orders, orderId)
  if (!order) return undefined
  return idList(order, "invoiceIds", "invoice_ids")
}

/**
 * Resolve the bill created by one invocation from the durable PO→bill relation.
 *
 * The caller snapshots `invoice_ids` immediately before dispatch. Post-read succeeds only when
 * every prior id is still present and exactly one new id appeared. Zero or multiple new ids are
 * intentionally unresolved; we never choose the last/highest bill.
 */
export function observeCreatedBill(
  orderId: string,
  invoiceIdsBefore: readonly string[],
  orders: readonly RowValueMap[],
): ObservedTransition {
  const created = singleAddedId(invoiceIdsBefore, purchaseOrderInvoiceIds(orderId, orders))
  if (!created) return {}

  const bill = recordRef(
    invoiceWorkflow.resource,
    created,
    invoiceWorkflow.module,
    purchaseOrderWorkflow.module,
  )
  return { outcome: "applied", createdRecords: [bill], next: bill }
}

export interface ReceiptTarget {
  moveId: string
  pickingId: string
}

/** Both canonical projections must agree; truthy values are never boolean proof. */
function receiptDone(move: RowValueMap): boolean | undefined {
  const done = firstNonNullKey(move, "isDone", "is_done")
  const state = firstNonNullKey(move, "state")
  if (typeof done !== "boolean" || typeof state !== "string") return undefined
  if (done !== (state === "done")) return undefined
  return done
}

/**
 * Resolve the exact open stock move that a receive command is about to advance.
 *
 * Zero matches leaves receipt proof unresolved; it does not establish a service line or success.
 * Multiple matches or malformed identities fail closed with a typed conflict.
 */
export function resolveOpenReceiptTarget(
  lineId: string,
  moves: readonly RowValueMap[],
): ReceiptTarget | undefined {
  const matches = moves.flatMap((move) => {
    const line = firstNonNullKey(move, "purchaseLineId", "purchase_line_id")
    const pickingId = firstNonNullKey(move, "pickingId", "picking_id")
    if (line == null || String(line) !== lineId) return []
    const done = receiptDone(move)
    if (done === undefined) {
      throw new WorkflowError("conflict", `Receipt move for purchase line ${lineId} has invalid or contradictory done evidence`)
    }
    const cancelled = String(firstNonNullKey(move, "state") ?? "") === "cancel"
    if (done || cancelled) return []
    const moveId = firstNonNullKey(move, "id")
    const isValidId = (id: unknown) =>
      (typeof id === "string" && /^[1-9]\d*$/.test(id)) ||
      (typeof id === "number" && Number.isSafeInteger(id) && id > 0) ||
      (typeof id === "bigint" && id > 0n)
    if (!isValidId(moveId) || !isValidId(pickingId)) {
      throw new WorkflowError("conflict", `Open receipt move for purchase line ${lineId} has an invalid identity`)
    }
    return [{ moveId: rowId(move), pickingId: String(pickingId) }]
  })
  if (matches.length > 1) {
    throw new WorkflowError("conflict", `Multiple open receipt moves match purchase line ${lineId}`)
  }
  return matches[0]
}

/**
 * Observe only the move/picking identity captured before dispatch. A later/higher-id move can
 * never replace it in the semantic result. An absent target provides no receipt proof.
 */
export function observeReceivedLine(
  lineId: string,
  target: ReceiptTarget | undefined,
  moves: readonly RowValueMap[],
): ObservedTransition {
  if (!target) return {}

  const move = moves.find((candidate) => rowId(candidate) === target.moveId)
  if (!move) return {}

  const line = firstNonNullKey(move, "purchaseLineId", "purchase_line_id")
  const pickingId = firstNonNullKey(move, "pickingId", "picking_id")
  const done = receiptDone(move)

  if (
    line == null ||
    String(line) !== lineId ||
    pickingId == null ||
    String(pickingId) !== target.pickingId ||
    !done
  ) {
    return {}
  }

  const receipt = recordRef(
    pickingWorkflow.resource,
    target.pickingId,
    pickingWorkflow.module,
    purchaseOrderWorkflow.module,
  )
  return { outcome: "applied", createdRecords: [receipt], next: receipt }
}

// ── Actions ─────────────────────────────────────────────────────────────────────

type RecordActionOptions = { label: string; execute: ExecuteAction<string> }

export const submitRequisitionAction = (o: RecordActionOptions) =>
  recordAction("purchasing.requisition.submit", "immediate", isRequisitionSubmittable, o)
export const approveRequisitionAction = (o: RecordActionOptions) =>
  recordAction("purchasing.requisition.approve", "immediate", isRequisitionApprovable, o)
export const convertRequisitionAction = (o: RecordActionOptions) =>
  recordAction("purchasing.requisition.convert", "immediate", isRequisitionConvertible, o)
export const closeRequisitionAction = (o: RecordActionOptions) =>
  recordAction("purchasing.requisition.close", "confirm", isRequisitionClosable, o)
export const cancelRequisitionAction = (o: RecordActionOptions) =>
  recordAction("purchasing.requisition.cancel", "destructive", isRequisitionCancellable, o)

export const sendPurchaseOrderAction = (o: RecordActionOptions) =>
  recordAction("purchasing.order.send", "immediate", isPurchaseOrderSendable, o)
export const confirmPurchaseOrderAction = (o: RecordActionOptions) =>
  recordAction("purchasing.order.confirm", "immediate", isPurchaseOrderConfirmable, o)
export const cancelPurchaseOrderAction = (o: RecordActionOptions) =>
  recordAction("purchasing.order.cancel", "destructive", isPurchaseOrderCancellable, o)

export interface ReceivePurchaseLineInput {
  lineId: string
  qty: number
  lotId?: string | null
}

/**
 * Receive against a purchase order line. Dispatched from a row it receives the full open
 * quantity; the receive form dispatches its own collected quantity/lot through the same `execute`.
 */
export function receivePurchaseLineAction(options: {
  label: string
  execute: ExecuteAction<ReceivePurchaseLineInput>
}): WorkflowAction<RowValueMap, ReceivePurchaseLineInput> {
  return {
    id: "purchasing.line.receive",
    label: options.label,
    kind: "immediate",
    canPresent: isPurchaseLineReceivable,
    prepare: (row) => ({ lineId: rowId(row), qty: purchaseLineOpenQty(row) }),
    execute: options.execute,
  }
}

export interface CreateBillFromPurchaseOrderInput<TParams> {
  orderId: string
  params: TParams
}

/** Form-backed: the surface collects journal/accounts, then dispatches the collected params. */
export function createBillFromPurchaseOrderAction<TParams>(options: {
  label: string
  execute: ExecuteAction<CreateBillFromPurchaseOrderInput<TParams>>
}): WorkflowAction<RowValueMap, CreateBillFromPurchaseOrderInput<TParams>> {
  return {
    id: "purchasing.order.create-bill",
    label: options.label,
    kind: "form",
    canPresent: isPurchaseOrderBillable,
    execute: options.execute,
  }
}

export interface AwardRfqBidInput {
  rfqId: string
  bidId: string
}

/** Presented against an RFQ bid row or typed award form; both dispatch the selected ids through `execute`. */
export function awardRfqBidAction(options: {
  label: string
  execute: ExecuteAction<AwardRfqBidInput>
}): WorkflowAction<RowValueMap, AwardRfqBidInput> {
  return {
    id: "purchasing.rfq.award",
    label: options.label,
    kind: "confirm",
    canPresent: isRfqBidAwardable,
    prepare: (row) => ({
      rfqId: String(firstNonNullKey(row, "rfqId", "rfq_id") ?? ""),
      bidId: rowId(row),
    }),
    execute: options.execute,
  }
}
