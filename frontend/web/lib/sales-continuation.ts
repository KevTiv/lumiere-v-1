import { advanceReviewedStep } from "@lumiere/query-hooks/hooks/reviewed-step"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { inOrderScope, stateName, type OrderToCashScope } from "@lumiere/query-hooks/hooks/order-to-cash"
import type { AiActionDraftPayload } from "@lumiere/query-hooks/hooks/ai-action-drafts"

export type SalesRow = Record<string, unknown>
export type SalesStage = keyof typeof salesCommands | "approval" | "settled" | "credited"

export const salesCommands = {
  confirm: ["Confirm order", "sale_order", "confirm"],
  prepare: ["Confirm transfer", "stock_picking", "write"],
  reserve: ["Reserve stock", "stock_picking", "write"],
  deliver: ["Validate delivery", "stock_picking", "write"],
  invoice: ["Create invoice", "account_move", "create"],
  postInvoice: ["Post invoice", "account_move", "write"],
  receive: ["Record customer payment", "payment", "create"],
  postPayment: ["Post payment", "payment", "post"],
  reconcile: ["Reconcile payment", "payment", "reconcile"],
  combined: ["Combine orders", "payment", "create"],
  refund: ["Record customer refund", "payment", "create"],
  postRefund: ["Post refund", "payment", "post"],
  reconcileRefund: ["Apply refund to credit", "payment", "reconcile"],
  deposit: ["Record deposit", "payment", "create"],
  bank: ["Reconcile bank statement line", "account_bank_statement_line", "write"],
  startReturn: ["Request return", "sale_order", "create"],
  confirmReturn: ["Confirm return", "sale_order", "write"],
  prepareReturn: ["Confirm incoming transfer", "stock_picking", "write"],
  reserveReturn: ["Reserve return", "stock_picking", "write"],
  receiveReturn: ["Receive returned goods", "stock_picking", "write"],
  credit: ["Create credit note", "account_move", "create"],
  postCredit: ["Post credit note", "account_move", "write"],
} as const

export type SalesPermission = (resource: string, action: (typeof salesCommands)[keyof typeof salesCommands][2]) => boolean

interface ShipmentMove {
  moveId: bigint
  lineId: bigint
  revision: number
  name: string
  quantity: number
  recorded: number
}

interface BillingBaseline {
  orderId: string
  companyId: string
  pickingIds: string[]
  invoiceIds: string[]
  lines: [string, number][]
}

export type Share = { orderId: string; sequence: number; balances: [string, number][] }
type Credit = { sequence: number; returnId: bigint; creditId: bigint; amount: number; residual: number; refundId?: bigint }

export interface SalesProgress {
  customerId?: bigint
  orders?: Share[]
  share?: number
  returnSequence?: number
  credits?: Credit[]
  refundId?: bigint
  refundCredit?: Credit
  stage: SalesStage
  orderId: bigint
  partnerId: bigint
  currencyId: bigint
  amount: number
  pickingIds: bigint[]
  invoiceIds: bigint[]
  paymentIds: bigint[]
  shipment: ShipmentMove[]
  shipped: Map<bigint, number>
  billing?: BillingBaseline
  items?: { id: string; name: string; quantity: number; unit: number }[]
  alternatives?: (keyof typeof salesCommands)[]
  pickingRevision?: number
  balances?: [string, number][]
  collectionSequence?: number
  allocationIds?: bigint[]
  bankLineId?: bigint
  bankSettled?: boolean
  returnable?: { id: string; name: string; quantity: number }[]
  returnId?: bigint
  returnLineId?: bigint
  returnQuantity?: number
  returnReason?: string
  returnPickingId?: bigint
  creditId?: bigint
  creditValue?: number
  due?: number
  balance?: number
  received: number
  paymentSequence?: number
  paymentAmount?: number
  pickingId?: bigint
  invoiceId?: bigint
  paymentId?: bigint
  approvalHref?: string
  paymentReference?: string
  revision: string
}

export type ReadRecord = (resource: "sale-orders" | "stock-pickings" | "account-moves" | "sales-invoice-results" | "sales-payment-results" | "collections" | "returns" | "refunds" | "return-orders", id: bigint, sequence?: number) =>
  Promise<{ data: SalesRow | null; relations?: { lines?: SalesRow[]; moves?: SalesRow[] } }>

function requireMatch(value: unknown): asserts value {
  if (!value) throw new Error("The linked records are incomplete or have changed. Review the order in Sales.")
}
function id(value: unknown) {
  const result = parseStrictU64(value)
  requireMatch(result)
  return result
}
function ids(values: unknown) {
  requireMatch(Array.isArray(values))
  const result = values.map(id)
  requireMatch(new Set(result).size === result.length)
  return result
}
function near(a: number, b: number) {
  return Math.abs(a - b) < 1e-8
}
// Accounting accepts at most six currency decimals. Remove binary noise
// from subtraction before setting a receipt input's default and maximum.
function money(value: number) {
  const clean = Math.round(value * 1e6) / 1e6
  return Math.abs(value - clean) < 1e-9 ? clean : value
}
function numeric(value: unknown) {
  requireMatch((typeof value === "number" || (typeof value === "string" && value.trim())) && Number.isFinite(Number(value)))
  return Number(value)
}
function option(value: unknown): unknown {
  if (value && typeof value === "object" && "none" in value) return null
  return value && typeof value === "object" && "some" in value ? value.some : value
}
function timestamp(value: unknown) {
  const micros = numeric(value && typeof value === "object" && "microsSinceUnixEpoch" in value ? value.microsSinceUnixEpoch : value)
  requireMatch(Number.isSafeInteger(micros))
  return micros
}
const tag = (value: unknown) => stateName(option(value)).replaceAll("_", "")

/** Resolve every edge again from an authorized receipt. Never use a chat
 * transcript, a client-supplied target id, or a reference search as proof. */
export async function readSalesProgress(scope: OrderToCashScope, draft: AiActionDraftPayload, read: ReadRecord): Promise<SalesProgress> {
  const review = draft.salesReview
  requireMatch(draft.reviewLocked && review && draft.reducerName === "create_sale_order" && draft.elevated &&
    draft.status === "approved" && !draft.executionError && draft.executedAt && id(draft.companyId) === scope.companyId)
  const orderId = id(draft.executionRecordId)
  const { data: order, relations } = await read("sale-orders", orderId)
  requireMatch(order && id(order.id) === orderId && inOrderScope(order, scope))
  const input = draft.paramsJson
  const partnerId = id(order.partnerInvoiceId)
  const currencyId = id(order.currencyId)
  const amount = money(numeric(order.amountTotal))
  requireMatch(id(order.partnerId) === id(input.partnerId) && partnerId === id(input.partnerInvoiceId ?? input.partnerId) &&
    id(order.partnerShippingId) === id(input.partnerShippingId ?? input.partnerId) &&
    (option(order.clientOrderRef) ?? null) === (input.clientOrderRef ?? null) &&
    currencyId === id(review.currencyId) && near(amount, review.total) && amount > 0 &&
    id(order.pricelistId) === id(input.pricelistId) && id(order.warehouseId) === id(input.warehouseId))
  const lines = relations?.lines
  const requested = input.orderLines
  const lineIds = order.orderLine
  requireMatch(Array.isArray(requested) && requested.length > 0 && Array.isArray(lineIds) && lines &&
    lines.length === requested.length && lines.length === lineIds.length && lines.length === review.lines.length &&
    new Set(lineIds.map(id)).size === lines.length)
  const ordered = lineIds.map((lineId, index) => {
    const row = lines.find(line => id(line.id) === id(lineId))
    const item = requested[index]
    const terms = review.lines[index]
    requireMatch(row && item && terms && inOrderScope(row, scope) && id(row.orderId) === orderId &&
      id(row.productId) === id(item.productId) && id(row.productUom) === id(item.uomId) &&
      numeric(row.productUomQty) === terms.quantity && numeric(row.priceUnit) === terms.price && numeric(row.discount) === 0)
    return row
  })
  const pickingIds = ids(order.pickingIds)
  const invoiceIds = ids(order.invoiceIds)
  const paymentIds: bigint[] = []
  const shipment: ShipmentMove[] = []
  const shipped = new Map<bigint, number>()
  const evidence: unknown[] = [draft.draftId, order, ordered]
  const pickingId = pickingIds.at(-1)
  const invoiceId = invoiceIds.at(-1)
  let received = 0
  let pickingRevision: number | undefined
  const progress = (stage: SalesStage, detail: Partial<SalesProgress> = {}): SalesProgress => ({
    stage, orderId, customerId: id(order.partnerId), pickingRevision, pickingId, invoiceId, partnerId, amount, currencyId,
    pickingIds, invoiceIds, paymentIds, shipment, shipped, received,
    revision: JSON.stringify(evidence, (_, v) => typeof v === "bigint" ? String(v) : v),
    ...detail,
  })
  const policy = review.invoicePolicy ?? "order"
  requireMatch(order.invoicePolicy === policy)
  const state = tag(order.state)
  if (state === "toapprove" || state === "draft" || state === "sent") {
    requireMatch(!pickingId && !invoiceId)
    if (state === "toapprove") return progress("approval")
    requireMatch(order.isLocked === false)
    return progress("confirm")
  }
  requireMatch(state === "sale" || state === "done")
  requireMatch(ordered.every(line => tag(line.productType)))
  const goods = ordered.filter(line => tag(line.productType) !== "service")
  requireMatch(Boolean(pickingId) === Boolean(goods.length))
  const delivered = new Map<bigint, number>()
  const moveIds = new Set<bigint>()
  let stockStep: "prepare" | "reserve" | "deliver" | undefined
  for (const [index, transfer] of pickingIds.entries()) {
    const { data: picking, relations: stock } = await read("stock-pickings", transfer)
    requireMatch(picking && id(picking.id) === transfer && inOrderScope(picking, scope) &&
      id(picking.saleId) === orderId && picking.isReturn === false && option(picking.pickingCode) === "outgoing")
    const parent = option(picking.backorderId)
    const children = ids(picking.backorderIds)
    const child = pickingIds[index + 1]
    requireMatch((index ? id(parent) === pickingIds[index - 1] : parent == null) &&
      (child ? children.length === 1 && children[0] === child : !children.length))
    const status = tag(picking.state)
    if (status !== "done") {
      requireMatch(!child)
      pickingRevision = timestamp(picking.updatedAt)
      if (status === "draft") stockStep = "prepare"
      else if (status === "confirmed") stockStep = "reserve"
      else if (status === "assigned") stockStep = "deliver"
      else throw new Error("Review the delivery in Inventory.")
    }
    const moves = stock?.moves
    const remaining = goods.filter(row => numeric(row.productUomQty) > (delivered.get(id(row.id)) ?? 0) + 1e-9)
    requireMatch(moves && moves.length && moves.length === remaining.length &&
      new Set(moves.map(move => id(move.saleLineId))).size === moves.length)
    const sorted = [...moves].sort((a, b) => String(a.id).localeCompare(String(b.id)))
    for (const move of sorted) {
      const moveId = id(move.id)
      const lineId = id(move.saleLineId)
      const line = remaining.find(row => id(row.id) === lineId)
      requireMatch(line && !moveIds.has(moveId) && inOrderScope(move, scope) && id(move.pickingId) === transfer &&
        id(move.productId) === id(line.productId) && id(move.productUom) === id(line.productUom))
      moveIds.add(moveId)
      const prior = delivered.get(lineId) ?? 0
      const quantity = numeric(move.productUomQty)
      const recorded = numeric(move.quantityDone)
      const demand = numeric(line.productUomQty)
      requireMatch(quantity > 0 && prior + quantity <= demand + 1e-9 && (child || near(prior + quantity, demand)))
      if (status === "done") {
        requireMatch(tag(move.state) === "done" && recorded === quantity)
        delivered.set(lineId, prior + recorded)
        shipped.set(moveId, recorded)
      } else {
        requireMatch(recorded >= 0 && recorded <= quantity && (status === "assigned" || recorded === 0) &&
          (status !== "assigned" || tag(move.state) === "assigned"))
        shipment.push({ moveId, lineId, revision: timestamp(move.writeDate), quantity, recorded, name: review.lines[ordered.indexOf(line)].name })
      }
    }
    evidence.push(picking, sorted)
  }

  // A return reduces delivered stock. Reconstruct the original shipment
  // only from the linked RMA and its completed inbound transfer.
  let returns: Partial<SalesProgress> = {}
  const credits: Credit[] = []
  const returnIds = new Set<bigint>()
  const refunds: Partial<SalesProgress> = {}
  let refundStage: "postRefund" | "reconcileRefund" | undefined
  let returnStage: SalesStage | undefined
  if (invoiceId) {
    for (let sequence = 1; sequence <= 64; sequence++) {
      const { data: receipt } = await read("returns", orderId, sequence)
      if (!receipt) break
      const returnId = id(receipt.id)
      requireMatch((!returnStage || returnStage === "credited") && !returnIds.has(returnId))
      returnIds.add(returnId)
      returns = { returnSequence: sequence }
      const { data: rma, relations } = await read("return-orders", returnId)
      const item = relations?.lines?.[0]
      requireMatch(rma && inOrderScope(rma, scope) && id(rma.id) === returnId && id(rma.saleOrderId) === orderId &&
        id(rma.partnerId) === id(order.partnerId) && item && relations?.lines?.length === 1 &&
        inOrderScope(item, scope) && id(item.returnOrderId) === returnId && item.toRefund === true &&
        ids(rma.lineIds).length === 1 && ids(rma.lineIds)[0] === id(item.id))
      const lineId = id(item.saleOrderLineId)
      const line = goods.find(row => id(row.id) === lineId)
      const quantity = numeric(item.productUomQty)
      requireMatch(line && id(item.productId) === id(line.productId) && id(item.productUom) === id(line.productUom) &&
        numeric(item.priceUnit) === numeric(line.priceUnit) && quantity > 0 && quantity <= numeric(line.qtyInvoiced))
      evidence.push(rma, item)
      const reason = option(rma.returnReason)
      requireMatch(typeof reason === "string" && reason.trim())
      Object.assign(returns, { returnId, returnLineId: lineId, returnQuantity: quantity, returnReason: reason })
      const state = tag(rma.state)
      if (state === "draft") {
        requireMatch(!option(rma.pickingId) && !option(rma.creditMoveId))
        returnStage = "confirmReturn"
      } else {
        const transfer = id(rma.pickingId)
        const { data: picking, relations: stock } = await read("stock-pickings", transfer)
        const move = stock?.moves?.[0]
        requireMatch(picking && id(picking.id) === transfer && inOrderScope(picking, scope) &&
          picking.isReturn === true && option(picking.pickingCode) === "incoming" && id(picking.saleId) === orderId &&
          move && stock?.moves?.length === 1 && id(move.pickingId) === transfer && inOrderScope(move, scope) &&
          id(move.saleLineId) === lineId && id(move.productId) === id(line.productId) &&
          id(move.productUom) === id(line.productUom) && numeric(move.productUomQty) === quantity)
        evidence.push(picking, move)
        returns.returnPickingId = transfer
        const status = tag(picking.state)
        if (state !== "refunded") requireMatch(!option(rma.creditMoveId))
        if (status !== "done") {
          requireMatch(state === "confirmed" && [0, quantity].includes(numeric(move.quantityDone)))
          if (status === "draft") returnStage = "prepareReturn"
          else if (status === "confirmed") returnStage = "reserveReturn"
          else if (status === "assigned") returnStage = "receiveReturn"
          else throw new Error("Review the return in Inventory.")
        } else {
          requireMatch(tag(move.state) === "done" && numeric(move.quantityDone) === quantity)
          requireMatch(numeric(delivered.get(lineId)) >= quantity)
          delivered.set(lineId, numeric(delivered.get(lineId)) - quantity)
          const terms = review.lines[ordered.indexOf(line)]
          returns.creditValue = money(quantity * (terms.price + (terms.tax ?? 0) / terms.quantity))
          if (state === "received") returnStage = "credit"
          else {
            const creditId = id(rma.creditMoveId)
            const { data: credit } = await read("account-moves", creditId)
            requireMatch(state === "refunded" && credit && inOrderScope(credit, scope) && id(credit.id) === creditId &&
              tag(credit.moveType) === "outrefund" && id(credit.saleOrderId) === orderId &&
              id(credit.partnerId) === partnerId && id(credit.currencyId) === currencyId &&
              near(numeric(credit.amountTotal), returns.creditValue) && ["draft", "posted"].includes(tag(credit.state)))
            returns.creditId = creditId
            evidence.push(credit)
            returnStage = tag(credit.state) === "posted" ? "credited" : "postCredit"
            if (returnStage === "credited") {
              const residual = numeric(credit.amountResidual)
              requireMatch(residual >= 0 && residual <= returns.creditValue && !credits.some(c => c.creditId === creditId))
              const saved: Credit = { sequence, returnId, creditId, amount: returns.creditValue, residual }
              const { data: refund } = await read("refunds", orderId, sequence)
              if (refund) {
                const paymentId = id(refund.id)
                const paid = ids(refund.reconciledInvoiceIds)
                const paymentReference = String(option(refund.ref ?? refund.ref_) ?? "").trim()
                requireMatch(paymentReference && inOrderScope(refund, scope) && id(refund.partnerId) === partnerId &&
                  tag(refund.partnerType) === "customer" && tag(refund.paymentType) === "outbound" &&
                  id(refund.currencyId) === currencyId && !ids(refund.reconciledBillIds).length &&
                  !credits.some(c => c.refundId === paymentId) && numeric(refund.amount) > 0 &&
                  numeric(refund.amount) <= saved.amount && ["notpaid", "paid"].includes(tag(refund.state)))
                evidence.push(refund)
                saved.refundId = paymentId
                if (paid.length) {
                  requireMatch(tag(refund.state) === "paid" && samePrefix([creditId], paid) && !residual)
                } else {
                  requireMatch(!refundStage && residual === numeric(refund.amount))
                  refundStage = tag(refund.state) === "paid" ? "reconcileRefund" : "postRefund"
                  Object.assign(refunds, { refundCredit: saved, paymentId, paymentReference, paymentAmount: residual })
                }
              }
              credits.push(saved)
            }
          }
        }
      }
    }
  }

  const items: NonNullable<SalesProgress["items"]> = []

  const billing: BillingBaseline = {
    orderId: String(orderId), companyId: String(scope.companyId),
    pickingIds: pickingIds.map(String), invoiceIds: invoiceIds.map(String), lines: [],
  }
  let billed = 0
  let due = 0
  for (const [index, row] of ordered.entries()) {
    const lineId = id(row.id)
    const terms = review.lines[index]
    const shippedQty = numeric(row.qtyDelivered)
    if (goods.includes(row)) requireMatch(near(shippedQty, delivered.get(lineId) ?? 0))
    const invoiced = numeric(row.qtyInvoiced)
    const eligible = !returnStage && policy === "delivery" ? shippedQty : terms.quantity
    requireMatch(invoiced >= 0 && invoiced <= eligible + 1e-9)
    const quantity = Math.max(0, eligible - invoiced)
    if (!returnStage && policy !== "delivery" && !stockStep) requireMatch(near(quantity, numeric(row.qtyToInvoice)))
    billing.lines.push([String(lineId), policy === "delivery" ? quantity : numeric(row.qtyToInvoice)])
    const unit = terms.price + (terms.tax ?? 0) / terms.quantity
    billed += invoiced * unit
    due += quantity * unit
    if (review.invoicePolicy) items.push({ id: String(lineId), name: terms.name, quantity, unit })
  }
  // Old reviews did not include line taxes. They only supported one full invoice.
  if (!review.invoicePolicy) {
    requireMatch(invoiceIds.length <= 1)
    if (invoiceId) { requireMatch(!due); billed = amount }
    else { requireMatch(!billed); due = amount }
  }
  requireMatch(billed + due <= amount + 1e-8)
  let total = 0
  const invoices: { key: bigint; balance: number; left: number; sequence: number }[] = []
  let draftValue: number | undefined
  for (const [index, invoiceKey] of invoiceIds.entries()) {
    const { data: invoice } = review.invoicePolicy
      ? await read("sales-invoice-results", orderId, index + 1)
      : await read("account-moves", invoiceKey)
    requireMatch(invoice && id(invoice.id) === invoiceKey && inOrderScope(invoice, scope) &&
      id(invoice.saleOrderId) === orderId && tag(invoice.moveType) === "outinvoice" &&
      id(invoice.partnerId) === partnerId && id(invoice.currencyId) === currencyId)
    evidence.push(invoice)
    const value = money(numeric(invoice.amountTotal))
    const balance = money(numeric(invoice.amountResidual))
    const last = invoiceKey === invoiceId
    total += value
    requireMatch(value > 0 && balance >= 0 && balance <= value && total <= billed + 1e-8)
    if (tag(invoice.state) === "draft") {
      requireMatch(last && balance === value)
      draftValue = value
      continue
    }
    requireMatch(tag(invoice.state) === "posted" &&
      tag(invoice.paymentState) === (balance === 0 ? "paid" : balance === value ? "notpaid" : "partial"))
    invoices.push({ key: invoiceKey, balance, left: value, sequence: 1 })
  }
  requireMatch(near(total, billed))

  // Replay allocations against the original face values, then compare every
  // residual. Legacy single-invoice receipts always precede order receipts.
  const balances: [string, number][] = invoices.filter(i => i.balance > 0).map(i => [String(i.key), i.balance])
  const balance = money(balances.reduce((sum, [, value]) => sum + value, 0))
  const pending: Partial<SalesProgress> = {}
  let pendingStage: "bank" | "postPayment" | "reconcile" | undefined
  const references = new Set<string>()
  const bank: Partial<SalesProgress> = {}
  function apply(payment: SalesRow, target?: typeof invoices[number]) {
    requireMatch(!pending.paymentId)
    evidence.push(payment)
    const paymentId = id(payment.id)
    const paymentAmount = numeric(payment.amount)
    const orders = (payment.orders as Share[] | undefined)?.map(({ orderId, sequence, balances }) => ({ orderId, sequence, balances }))
    let share = paymentAmount
    let combinedIds: bigint[] | undefined
    if (orders) {
      requireMatch(!target && !payment.bankLine && Array.isArray(orders) && orders.length >= 2 && orders.length <= 12)
      ids(orders.map(part => part.orderId))
      const here = orders.find(part => id(part.orderId) === orderId)
      requireMatch(here && here.sequence === sequence)
      const all = orders.flatMap(part => part.balances)
      combinedIds = ids(all.map(([invoice]) => invoice))
      requireMatch(all.every(([, n]) => numeric(n) > 0) && near(all.reduce((sum, [, n]) => sum + n, 0), paymentAmount))
      share = money(here.balances.reduce((sum, [, n]) => sum + n, 0))
      requireMatch(share > 0 && here.balances.every(([key,n]) => near(n, numeric(invoices.find(row => row.key === id(key))?.left))))
      requireMatch(samePrefix(here.balances.map(([key]) => id(key)), invoices.filter(row => row.left > 0).slice(0, here.balances.length).map(row => row.key)))
    }
    const paymentReference = String(option(payment.ref ?? payment.ref_) ?? "").trim()
    const line = payment.bankLine as SalesRow | undefined
    requireMatch(!paymentIds.includes(paymentId) && inOrderScope(payment, scope) && id(payment.partnerId) === partnerId &&
      tag(payment.partnerType) === "customer" && tag(payment.paymentType) === "inbound" &&
      id(payment.currencyId) === currencyId && paymentAmount > 0 && share + received <= amount + 1e-8 &&
      !ids(payment.reconciledBillIds).length)
    if (line) {
      const linked = ids(line.paymentIds)
      requireMatch(!target && linked.length === 1 && linked[0] === paymentId && id(line.organizationId) === scope.organizationId &&
        near(numeric(line.amount), paymentAmount) && typeof line.isReconciled === "boolean")
      bank.bankLineId = id(line.id)
      bank.bankSettled = line.isReconciled
    } else {
      const key = `${target?.key ?? "order"}:${paymentReference}`
      requireMatch(paymentReference && !references.has(key))
      references.add(key)
    }
    paymentIds.push(paymentId)
    const allocated = ids(payment.reconciledInvoiceIds)
    const status = tag(payment.state)
    const allocationIds: bigint[] = []
    let remaining = share
    for (const row of target ? [target] : invoices) {
      if (remaining <= 1e-8) break
      if (!row.left) continue
      allocationIds.push(row.key)
      const portion = Math.min(row.left, remaining)
      if (allocated.length) row.left = money(row.left - portion)
      remaining = money(remaining - portion)
    }
    if (!allocated.length) {
      requireMatch(["notpaid", "paid"].includes(status) && (!target || (!remaining && target.balance >= paymentAmount)))
      if (line) requireMatch(!line.isReconciled && near(paymentAmount, balance))
      pendingStage = line ? "bank" : status === "notpaid" ? "postPayment" : "reconcile"
      Object.assign(pending, { paymentId, paymentAmount, paymentReference, allocationIds: combinedIds ?? allocationIds,
        share, orders, paymentSequence: target?.sequence })
      return
    }
    if (line) requireMatch(line.isReconciled && !numeric(line.amountResidual))
    requireMatch(status === "paid" && near(remaining, 0) && samePrefix(combinedIds ?? allocationIds, allocated))
    received = money(received + share)
  }
  for (const row of invoices) {
    for (; row.sequence <= 64; row.sequence++) {
      const { data: payment } = await read("sales-payment-results", row.key, row.sequence)
      if (!payment) break
      apply(payment, row)
      if (pending.paymentId || !row.left) break
    }
  }
  let sequence = 1
  for (; sequence <= 64; sequence++) {
    const { data: payment } = await read("collections", orderId, sequence)
    if (!payment) break
    apply(payment)
    if (payment.orders) {
      // Verify the other invoices as well as this order's share. The
      // receipt alone does not establish that the balances actually moved.
      const settled = ids(payment.reconciledInvoiceIds).length > 0
      for (const part of payment.orders as Share[]) {
        if (id(part.orderId) === orderId) continue
        const { data: linked } = await read("collections", id(part.orderId), part.sequence)
        requireMatch(linked && inOrderScope(linked, scope) && id(linked.id) === id(payment.id))
        for (const [key, outstanding] of part.balances) {
          const { data: bill } = await read("account-moves", id(key))
          requireMatch(bill && inOrderScope(bill, scope) && id(bill.id) === id(key) &&
            id(bill.saleOrderId) === id(part.orderId) && id(bill.partnerId) === partnerId &&
            id(bill.currencyId) === currencyId && tag(bill.moveType) === "outinvoice" && tag(bill.state) === "posted" &&
            near(numeric(bill.amountResidual), settled ? 0 : outstanding))
          evidence.push(bill)
        }
      }
    }
    if (pending.paymentId) break
  }
  requireMatch(invoices.every(i => near(i.left, i.balance)))
  const work = due > 1e-8 && (!stockStep || policy === "delivery") ? "invoice" : stockStep
  const detail = { balances, balance, billing, items, due: money(due), ...pending, ...bank, collectionSequence: sequence }
  if (draftValue) return progress("postInvoice", { ...detail, balance: draftValue })
  if (pendingStage && (pendingStage !== "reconcile" || balance + 1e-8 >= numeric(pending.share ?? pending.paymentAmount))) {
    return progress(pendingStage, detail)
  }
  if (balance && !pendingStage) {
    const single = sequence === 1 && balances.length === 1 ? invoices.find(i => i.balance > 0) : undefined
    requireMatch(sequence <= 64 && (!single || single.sequence <= 64))
    return progress("receive", { ...detail, invoiceId: single?.key ?? invoiceId, paymentSequence: single?.sequence,
      alternatives: work ? ["bank", work, "combined"] : ["bank", "combined"] })
  }
  if (work) return progress(work, { ...detail, alternatives: !invoiceId && !paymentIds.length ? ["deposit"] : [] })
  requireMatch(!pendingStage && near(total, amount) && near(received, amount))
  const returnable = goods.map(line => ({
    id: String(line.id), name: review.lines[ordered.indexOf(line)].name, quantity: numeric(line.qtyDelivered),
  })).filter(item => item.quantity > 0)
  const history = { ...returns, ...bank, credits, returnable, returnSequence: returnIds.size }
  if (refundStage) return progress(refundStage, { ...history, ...refunds })
  if (returnStage && returnStage !== "credited") return progress(returnStage, history)
  const alternatives: SalesProgress["alternatives"] = []
  if (returnable.length && returnIds.size < 64) alternatives.push("startReturn")
  if (credits.some(c => c.residual > 0 && !c.refundId)) alternatives.push("refund")
  return progress(returnStage ?? "settled", { ...history, alternatives })
}

const workStages: SalesStage[] = ["prepare", "reserve", "deliver", "invoice"]
const paidStages: SalesStage[] = [...workStages, "receive", "settled"]
const successors: Record<SalesStage, SalesStage[]> = {
  confirm: ["approval", "prepare", "invoice"], approval: [], prepare: ["reserve"], reserve: ["deliver"],
  deliver: ["invoice", "prepare", "receive", "reconcile"], invoice: ["postInvoice"], postInvoice: [...workStages, "receive", "reconcile"],
  combined: ["postPayment"], refund: ["postRefund"], postRefund: ["approval", "reconcileRefund"],
  reconcileRefund: ["credited"], receive: ["postPayment"], deposit: ["postPayment"], bank: ["bank", "approval", ...paidStages],
  postPayment: ["approval", "reconcile", ...workStages], reconcile: paidStages,
  settled: [], startReturn: ["confirmReturn"], confirmReturn: ["prepareReturn", "reserveReturn", "receiveReturn"],
  prepareReturn: ["reserveReturn"], reserveReturn: ["receiveReturn"], receiveReturn: ["credit"],
  credit: ["postCredit"], postCredit: ["credited"], credited: [],
}

function positive(value: string | undefined, maximum: number) {
  if (!value || !/^(?:\d+\.?\d*|\.\d+)$/.test(value) || !(Number(value) > 0 && Number(value) <= maximum)) {
    throw new Error(`Enter an amount or quantity above zero and at most ${maximum}.`)
  }
  return Number(value)
}

export function deliveryQuantities(step: SalesProgress, values: Record<string, string>) {
  return step.shipment.map(({ moveId, quantity, recorded }) => {
    const quantityDone = positive(values[`quantity-${moveId}`], quantity)
    if (recorded && quantityDone !== recorded) throw new Error("Review the recorded quantity in Inventory.")
    return { moveId, quantityDone, short: quantityDone < quantity, record: !recorded && quantityDone < quantity }
  })
}

function samePrefix(before: bigint[], after: bigint[], count = 0) {
  return after.length === before.length + count && before.every((key, index) => key === after[index])
}

export function invoiceSelection(step: SalesProgress, values: Record<string, string>) {
  const lines = step.items ?? []
  if (!lines.length) return { baseline: step.billing, total: numeric(step.due) }
  if (values.percentage) {
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(values.percentage) || lines.some(item => values[`invoice-${item.id}`] !== undefined)) {
      throw new Error("Choose either invoice quantities or a percentage with up to two decimals.")
    }
    const basisPoints = Math.round(positive(values.percentage, 100) * 100)
    const total = money(lines.reduce((sum, item) => sum + item.quantity * basisPoints / 10000 * item.unit, 0))
    if (!total) throw new Error("Choose a positive invoice amount.")
    return { baseline: { ...step.billing, basisPoints }, total }
  }
  const quantities = lines.map(item => {
    const raw = values[`invoice-${item.id}`]
    if (raw === undefined) return item.quantity
    if (/^0+(?:\.0*)?$/.test(raw)) return 0
    return positive(raw, item.quantity)
  })
  const total = money(quantities.reduce((sum, qty, index) => sum + qty * lines[index].unit, 0))
  if (!(total > 0)) throw new Error("Choose at least one invoice quantity.")
  const custom = quantities.some((q, index) => q !== lines[index].quantity)
  return { baseline: custom ? { ...step.billing, quantities } : step.billing, total }
}

export function advanceSales(
  reviewed: SalesProgress, read: () => Promise<SalesProgress>,
  permitted: SalesPermission, write: (current: SalesProgress) => Promise<void>,
  values: Record<string, string> = {},
): Promise<SalesProgress> {
  const stage = reviewed.stage
  return advanceReviewedStep({
    read, write: current => write({ ...current, stage, orders: stage === "combined" ? reviewed.orders : current.orders }),
    check(current) {
      if (stage === "approval" || stage === "settled" || stage === "credited" ||
          (current.stage !== stage && !current.alternatives?.includes(stage)) ||
          current.revision !== reviewed.revision || current.orderId !== reviewed.orderId) {
        throw new Error("The order changed. Refresh and review the current step.")
      }
      const [, resource, action] = salesCommands[stage]
      if (!permitted(resource, action)) throw new Error("You do not have permission for this step.")
      if (stage === "deliver" && deliveryQuantities(current, values).some(move => move.record) &&
          !permitted("stock_move", "write")) throw new Error("Partial delivery requires stock move write permission.")
      if (stage === "invoice") invoiceSelection(current, values)
      if (stage === "receive" || stage === "deposit") {
        const amount = positive(values.amount, stage === "deposit" ? current.amount : numeric(current.balance))
        if ((current.paymentSequence ?? current.collectionSequence) === 64 && amount !== current.balance) {
          throw new Error("The final receipt must clear the balance.")
        }
        if (!values.ref?.trim()) throw new Error("Enter a receipt reference.")
      }
      if (stage === "combined") {
        const orders = reviewed.orders
        requireMatch(orders && orders.length > 1 && orders[0].orderId === String(current.orderId) &&
          orders[0].sequence === current.collectionSequence &&
          JSON.stringify(orders[0].balances) === JSON.stringify(current.balances) &&
          combinedTotal(orders) === Number(values.amount) && values.ref?.trim())
      }
      if (stage === "refund") {
        const selected = current.credits?.find(c => String(c.creditId) === values.creditId)
        requireMatch(selected && !selected.refundId && selected.residual > 0 && values.ref?.trim())
      }
      if (stage === "bank") {
        const line = id(values.bankLineId)
        if (!current.bankSettled && current.bankLineId && current.bankLineId !== line) throw new Error("The statement line changed.")
      }
      if (stage === "startReturn") {
        const line = current.returnable?.find(item => item.id === values.lineId)
        if (!line || !values.reason?.trim()) throw new Error("Choose an item and enter the reason for return.")
        positive(values.quantity, line.quantity)
      }
    },
    verified(current, result) {
      const expected = successors[stage]
      const continued = result.stage === "receive" && result.alternatives?.some(next => expected.includes(next))
      const newPayment = stage === "combined" || stage === "receive" || stage === "deposit" || (stage === "bank" && (!current.bankLineId || current.bankSettled))
      if (result.orderId !== current.orderId || (!expected.includes(result.stage) && !continued) ||
          !samePrefix(current.invoiceIds, result.invoiceIds, stage === "invoice" ? 1 : 0) ||
          !samePrefix(current.paymentIds, result.paymentIds, newPayment ? 1 : 0) ||
          (stage !== "startReturn" && current.returnId && result.returnId !== current.returnId) ||
          (stage !== "startReturn" && current.returnPickingId && result.returnPickingId !== current.returnPickingId)) return false
      if (stage === "confirm") return true
      const delivery = stage === "deliver" ? deliveryQuantities(current, values) : []
      if (!samePrefix(current.pickingIds, result.pickingIds, delivery.some(move => move.short) ? 1 : 0) ||
          !delivery.every(move => result.shipped.get(move.moveId) === move.quantityDone)) return false
      switch (stage) {
        case "invoice": return near(numeric(result.balance), invoiceSelection(current, values).total)
        case "deposit":
        case "receive": return result.paymentReference === values.ref.trim() && result.paymentAmount === Number(values.amount)
        case "postPayment": return result.paymentId === current.paymentId && result.paymentAmount === current.paymentAmount
        case "reconcile": return near(result.received - current.received, numeric(current.share ?? current.paymentAmount))
        case "combined": return JSON.stringify(result.orders) === JSON.stringify(reviewed.orders) &&
          result.paymentAmount === Number(values.amount) && result.paymentReference === values.ref.trim()
        case "refund": return result.refundCredit?.creditId === id(values.creditId) &&
          result.paymentReference === values.ref.trim() && result.paymentAmount === current.credits?.find(c => c.creditId === id(values.creditId))?.residual
        case "postRefund": return result.paymentId === current.paymentId && result.refundCredit?.creditId === current.refundCredit?.creditId
        case "reconcileRefund": return !!result.credits?.some(c => c.refundId === current.paymentId && c.creditId === current.refundCredit?.creditId && !c.residual)
        case "bank": return result.bankLineId === id(values.bankLineId) && (result.bankSettled ?
          near(result.received - current.received, numeric(current.balance)) : !!newPayment && !!result.paymentId)
        case "startReturn": return result.returnId !== current.returnId && result.returnSequence === (current.returnSequence ?? 0) + 1 && result.returnLineId === id(values.lineId) &&
          result.returnQuantity === Number(values.quantity) && result.returnReason === values.reason.trim()
        case "postCredit": return result.creditId === current.creditId
        default: return true
      }
    },
  })
}

export function combinedTotal(orders: Share[]) {
  return money(orders.flatMap(part => part.balances).reduce((sum, [, balance]) => sum + balance, 0))
}

export async function reviewCombinedOrders(scope: OrderToCashScope, current: SalesProgress, input: string, read: ReadRecord): Promise<Share[]> {
  const others = ids(input.split(",").map(key => key.trim()))
  if (!others.length || others.length > 11 || others.includes(current.orderId) || !current.collectionSequence || !current.balances?.length) {
    throw new Error("Choose one to eleven other orders for this customer.")
  }
  const orders = [{ orderId: String(current.orderId), sequence: current.collectionSequence, balances: current.balances }]
  for (const orderId of others) {
    const { data: order } = await read("sale-orders", orderId)
    requireMatch(order && id(order.id) === orderId && inOrderScope(order, scope) &&
      ["sale", "done"].includes(tag(order.state)) && id(order.partnerInvoiceId) === current.partnerId &&
      id(order.partnerId) === current.customerId && id(order.currencyId) === current.currencyId)
    const balances: Share["balances"] = []
    for (const key of ids(order.invoiceIds)) {
      const { data: bill } = await read("account-moves", key)
      requireMatch(bill && inOrderScope(bill, scope) && id(bill.id) === key && id(bill.saleOrderId) === orderId &&
        id(bill.partnerId) === current.partnerId && id(bill.currencyId) === current.currencyId &&
        tag(bill.moveType) === "outinvoice" && tag(bill.state) === "posted")
      const balance = money(numeric(bill.amountResidual))
      requireMatch(balance >= 0 && balance <= numeric(bill.amountTotal))
      if (balance) balances.push([String(key), balance])
    }
    let sequence = 1
    for (; sequence <= 64; sequence++) {
      const { data: prior } = await read("collections", orderId, sequence)
      if (!prior) break
      requireMatch(inOrderScope(prior, scope) && tag(prior.state) === "paid" && ids(prior.reconciledInvoiceIds).length)
    }
    requireMatch(sequence <= 64 && balances.length)
    orders.push({ orderId: String(orderId), sequence, balances })
  }
  ids(orders.flatMap(part => part.balances.map(([key]) => key)))
  return orders
}
