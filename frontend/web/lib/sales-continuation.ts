import { salesCommands, salesPermissionError, type SalesPermission } from "./assistant-permissions"
export { salesCommands, type SalesPermission } from "./assistant-permissions"
import type { QueryRow } from "@lumiere/query-hooks/http"
import { advanceReviewedStep } from "@lumiere/query-hooks/hooks/reviewed-step"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { inOrderScope, stateName, type OrderToCashScope } from "@lumiere/query-hooks/hooks/order-to-cash"
import type { AiActionDraftPayload } from "@lumiere/query-hooks/hooks/ai-action-drafts"

export type SalesRow = QueryRow
export type SalesStage = keyof typeof salesCommands | "approval" | "settled" | "credited"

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

export type Share = { orderId: string; sequence: number; balances: [string, number][]; amount?: number }
type Credit = { sequence: number; returnId: bigint; creditId: bigint; amount: number; residual: number; refundIds: bigint[] }
type Replacement = { returnId: bigint; orderId: bigint; state: string; total: number }

export interface SalesProgress {
  customerId?: bigint
  orders?: Share[]
  share?: number
  reconciledOrders?: Share[]
  returnSequence?: number
  credits?: Credit[]
  refundCredit?: Credit
  refundReferences?: string[]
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
  exchange?: { name: string; productId: bigint; uomId: bigint; priceUnit: number; total: number; revision: number; orderRevision: number }
  replacements?: Replacement[]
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

export type ReadRecord = (resource: "sale-orders" | "stock-pickings" | "account-moves" | "sales-invoice-results" | "sales-payment-results" | "collections" | "returns" | "exchanges" | "refunds" | "return-orders", id: bigint, sequence?: number, refundSequence?: number) =>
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

async function readReplacement(scope: OrderToCashScope, read: ReadRecord, order: SalesRow, line: SalesRow,
  sequence: number, returnId: bigint, quantity: number, total: number, evidence: unknown[]): Promise<Replacement | undefined> {
  const { data: receipt } = await read("exchanges", id(order.id), sequence)
  if (!receipt) return
  const orderId = id(receipt.id)
  const { data: replacement, relations } = await read("sale-orders", orderId)
  const linked = (row: SalesRow) => inOrderScope(row, scope) && id(row.originSoId) === id(order.id) &&
    option(row.origin) === `exchange:RMA/${returnId}` && id(row.partnerId) === id(order.partnerId) &&
    id(row.partnerInvoiceId) === id(order.partnerInvoiceId) && id(row.currencyId) === id(order.currencyId)
  requireMatch(orderId !== id(order.id) && linked(receipt) && replacement && id(replacement.id) === orderId && linked(replacement))
  const state = tag(replacement.state)
  requireMatch(["draft", "sent", "toapprove", "sale", "done", "cancelled"].includes(state))
  const amount = money(numeric(replacement.amountTotal))
  if (state === "draft") {
    const item = relations?.lines?.[0]
    requireMatch(id(replacement.partnerShippingId) === id(order.partnerShippingId) &&
      id(replacement.pricelistId) === id(order.pricelistId) && id(replacement.warehouseId) === id(order.warehouseId) &&
      near(amount, total) && numeric(replacement.amountPaid) === 0 &&
      !ids(replacement.pickingIds).length && !ids(replacement.invoiceIds).length &&
      item && relations?.lines?.length === 1 && samePrefix([id(item.id)], ids(replacement.orderLine)) &&
      inOrderScope(item, scope) && id(item.orderId) === orderId &&
      id(item.productId) === id(line.productId) && id(item.productUom) === id(line.productUom) &&
      parseStrictU64(item.productVariantId) === parseStrictU64(line.productVariantId) &&
      samePrefix(ids(line.taxId), ids(item.taxId)) &&
      numeric(item.productUomQty) === quantity && numeric(item.priceUnit) === numeric(line.priceUnit) &&
      numeric(item.discount) === 0 && numeric(item.qtyInvoiced) === 0 && numeric(item.qtyDelivered) === 0)
  }
  evidence.push(replacement, relations?.lines)
  return { orderId, returnId, state, total: amount }
}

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
  const replacements: Replacement[] = []
  const returnIds = new Set<bigint>()
  const refunds: Partial<SalesProgress> = {}
  const refundIds = new Set<bigint>()
  const refundRefs = new Set<string>()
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
          const replacement = await readReplacement(scope, read, order, line, sequence, returnId, quantity, returns.creditValue, evidence)
          if (replacement) {
            requireMatch(!replacements.some(previous => previous.orderId === replacement.orderId))
            replacements.push(replacement)
          } else if (state === "received" && terms.price > 0 && review.invoicePolicy &&
              rma.writeDate != null && order.writeDate != null && Array.isArray(line.taxId)) {
            returns.exchange = {
              name: terms.name, productId: id(line.productId), uomId: id(line.productUom),
              priceUnit: terms.price, total: returns.creditValue, revision: timestamp(rma.writeDate), orderRevision: timestamp(order.writeDate),
            }
          }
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
              const residual = money(numeric(credit.amountResidual))
              requireMatch(residual >= 0 && residual <= returns.creditValue && !credits.some(c => c.creditId === creditId))
              const saved: Credit = { sequence, returnId, creditId, amount: returns.creditValue, residual, refundIds: [] }
              let remaining: number | undefined
              for (let n = 1; n <= 64; n++) {
                const { data: refund } = await read("refunds", orderId, sequence, n)
                if (!refund) break
                const paymentId = id(refund.id)
                const paid = ids(refund.reconciledInvoiceIds)
                const paymentReference = String(option(refund.ref ?? refund.ref_) ?? "").trim()
                const paymentAmount = numeric(refund.amount)
                const reviewed = numeric(refund.balance)
                requireMatch(paymentReference && !refundRefs.has(paymentReference) && !refundIds.has(paymentId) &&
                  inOrderScope(refund, scope) && id(refund.partnerId) === partnerId &&
                  tag(refund.partnerType) === "customer" && tag(refund.paymentType) === "outbound" &&
                  id(refund.currencyId) === currencyId && !ids(refund.reconciledBillIds).length &&
                  id(refund.creditId) === creditId && refund.refundSequence === n &&
                  (remaining === undefined ? reviewed <= saved.amount : near(remaining, reviewed)) &&
                  paymentAmount > 0 && paymentAmount <= reviewed && (n < 64 || paymentAmount === reviewed) &&
                  ["notpaid", "paid"].includes(tag(refund.state)))
                evidence.push(refund)
                saved.refundIds.push(paymentId)
                refundIds.add(paymentId)
                refundRefs.add(paymentReference)
                if (paid.length) {
                  requireMatch(tag(refund.state) === "paid" && samePrefix([creditId], paid))
                  remaining = money(reviewed - paymentAmount)
                } else {
                  requireMatch(!refundStage && near(residual, reviewed))
                  refundStage = tag(refund.state) === "paid" ? "reconcileRefund" : "postRefund"
                  Object.assign(refunds, { refundCredit: saved, paymentId, paymentReference, paymentAmount })
                  break
                }
              }
              requireMatch(remaining === undefined || near(remaining, residual))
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
  const linkedOrders = new Map<bigint, Map<number, SalesRow>>()
  let reconciledOrders: Share[] | undefined
  function apply(payment: SalesRow, target?: typeof invoices[number]) {
    requireMatch(!pending.paymentId)
    evidence.push(payment)
    const paymentId = id(payment.id)
    const paymentAmount = numeric(payment.amount)
    const orders = paymentOrders(payment)
    let share = paymentAmount
    let combinedIds: bigint[] | undefined
    if (orders) {
      requireMatch(!target && !payment.bankLine)
      combinedIds = checkShares(orders, paymentAmount)
      const here = orders.find(part => id(part.orderId) === orderId)
      requireMatch(here && here.sequence === sequence)
      share = here.amount ?? orderBalance(here)
      const open = invoices.filter(row => row.left > 0)
      requireMatch(here.balances.every(([key, n], i) => open[i]?.key === id(key) && near(open[i].left, n)))
      if (!ids(payment.reconciledInvoiceIds).length) requireMatch(here.balances.length === open.length)
      for (const part of orders) {
        const key = id(part.orderId)
        if (key === orderId) continue
        const history = linkedOrders.get(key) ?? new Map<number, SalesRow>()
        requireMatch(!history.has(part.sequence))
        history.set(part.sequence, payment)
        linkedOrders.set(key, history)
      }
    }
    const paymentReference = String(option(payment.ref ?? payment.ref_) ?? "").trim()
    const line = payment.bankLine as SalesRow | undefined
    requireMatch(!paymentIds.includes(paymentId) && !refundIds.has(paymentId) && inOrderScope(payment, scope) && id(payment.partnerId) === partnerId &&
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
    reconciledOrders = orders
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
    if (pending.paymentId) break
  }
  for (const [linkedOrder, history] of linkedOrders) {
    await verifyLinkedPayments(scope, read, linkedOrder, history, partnerId, currencyId, evidence)
  }
  requireMatch(invoices.every(i => near(i.left, i.balance)))
  const work = due > 1e-8 && (!stockStep || policy === "delivery") ? "invoice" : stockStep
  const detail = { balances, balance, billing, items, due: money(due), ...pending, ...bank, collectionSequence: sequence, reconciledOrders }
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
  const history = { ...returns, ...bank, credits, replacements, returnable, returnSequence: returnIds.size,
    reconciledOrders, refundReferences: [...refundRefs] }
  if (refundStage) return progress(refundStage, { ...history, ...refunds })
  if (returnStage === "credit" && returns.exchange) return progress("credit", { ...history, alternatives: ["exchange"] })
  if (returnStage && returnStage !== "credited") return progress(returnStage, history)
  const alternatives: SalesProgress["alternatives"] = []
  if (returnable.length && returnIds.size < 64) alternatives.push("startReturn")
  if (credits.some(c => c.residual > 0 && c.refundIds.length < 64)) alternatives.push("refund")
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
  exchange: ["credit"], credit: ["postCredit"], postCredit: ["credited"], credited: [],
}

function positive(value: string | undefined, maximum: number) {
  if (!value || !/^(?:\d+\.?\d*|\.\d+)$/.test(value) || !(Number(value) > 0 && Number(value) <= maximum)) {
    throw new Error(`Enter an amount or quantity above zero and at most ${maximum}.`)
  }
  return Number(value)
}

function validPayment(amount: number, maximum: number) {
  if (!Number.isFinite(amount) || amount <= 0 || amount > maximum || Number(amount.toFixed(6)) !== amount) {
    throw new Error(`Enter a positive payment up to ${maximum} with at most six decimal places.`)
  }
}

export function selectedRefund(step: SalesProgress, values: Record<string, string>) {
  const credit = step.credits?.find(c => String(c.creditId) === values.creditId)
  if (!credit || credit.residual <= 0 || credit.refundIds.length >= 64) throw new Error("Choose an outstanding credit.")
  if (!values.ref?.trim() || step.refundReferences?.includes(values.ref.trim())) throw new Error("Enter a new refund reference.")
  const amount = positive(values.amount ?? String(credit.residual), credit.residual)
  validPayment(amount, credit.residual)
  const refundSequence = credit.refundIds.length + 1
  if (refundSequence === 64 && amount !== credit.residual) throw new Error("The final refund must clear the credit.")
  return { credit, amount, refundSequence }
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
      const denial = salesPermissionError(stage, permitted, () => deliveryQuantities(current, values))
      if (denial) throw new Error(denial)
      if (stage === "exchange") requireMatch(current.exchange && current.returnId && !current.creditId)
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
          values.ref?.trim())
        checkShares(orders, Number(values.amount))
      }
      if (stage === "refund") selectedRefund(current, values)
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
        case "postPayment": return result.paymentId === current.paymentId && result.paymentAmount === current.paymentAmount &&
          JSON.stringify(result.orders) === JSON.stringify(current.orders)
        case "reconcile": return near(result.received - current.received, numeric(current.share ?? current.paymentAmount)) &&
          JSON.stringify(result.reconciledOrders) === JSON.stringify(current.orders)
        case "combined": return JSON.stringify(result.orders) === JSON.stringify(reviewed.orders) &&
          result.paymentAmount === Number(values.amount) && result.paymentReference === values.ref.trim()
        case "refund": {
          const { credit, amount } = selectedRefund(current, values)
          return result.refundCredit?.creditId === credit.creditId && result.refundCredit.residual === credit.residual &&
            samePrefix(credit.refundIds, result.refundCredit.refundIds, 1) && result.refundCredit.refundIds.at(-1) === result.paymentId &&
            result.paymentReference === values.ref.trim() && result.paymentAmount === amount
        }
        case "postRefund":
        case "reconcileRefund": {
          const before = current.refundCredit
          const after = result.credits?.find(c => c.creditId === before?.creditId)
          if (!before || !after || !samePrefix(before.refundIds, after.refundIds) || after.refundIds.at(-1) !== current.paymentId) return false
          return stage === "postRefund"
            ? result.paymentId === current.paymentId && result.paymentAmount === current.paymentAmount && before.residual === after.residual
            : near(before.residual - after.residual, numeric(current.paymentAmount))
        }
        case "bank": return result.bankLineId === id(values.bankLineId) && (result.bankSettled ?
          near(result.received - current.received, numeric(current.balance)) : !!newPayment && !!result.paymentId)
        case "startReturn": return result.returnId !== current.returnId && result.returnSequence === (current.returnSequence ?? 0) + 1 && result.returnLineId === id(values.lineId) &&
          result.returnQuantity === Number(values.quantity) && result.returnReason === values.reason.trim()
        case "exchange": {
          const draft = result.replacements?.at(-1)
          return !!draft && draft.returnId === current.returnId && draft.state === "draft" &&
            near(draft.total, numeric(current.exchange?.total)) && !result.exchange && !result.creditId &&
            result.returnQuantity === current.returnQuantity && result.returnLineId === current.returnLineId &&
            samePrefix(current.replacements?.map(r => r.orderId) ?? [], result.replacements?.map(r => r.orderId) ?? [], 1)
        }
        case "postCredit": return result.creditId === current.creditId
        default: return true
      }
    },
  })
}

export function orderBalance(part: Share) {
  return money(part.balances.reduce((sum, [, balance]) => sum + balance, 0))
}

export function combinedTotal(orders: Share[]) {
  return money(orders.reduce((sum, part) => sum + (part.amount ?? orderBalance(part)), 0))
}

function paymentOrders(payment: SalesRow) {
  requireMatch(payment.orders === undefined || Array.isArray(payment.orders))
  return (payment.orders as Share[] | undefined)?.map(({ orderId, sequence, balances, amount }) =>
    ({ orderId, sequence, balances, amount }))
}

// An order can receive its own later payments between two shared ones.
// Replay the linked receipts once per order from its first shared snapshot,
// then compare the resulting residuals with the actual posted invoices.
async function verifyLinkedPayments(scope: OrderToCashScope, read: ReadRecord, orderId: bigint,
  history: Map<number, SalesRow>, partnerId: bigint, currencyId: bigint, evidence: unknown[]) {
  const balances = new Map<bigint, number>()
  const seen = new Set<bigint>()
  const last = Math.max(...history.keys())
  for (let n = Math.min(...history.keys()); n <= 64; n++) {
    const { data: payment } = await read("collections", orderId, n)
    if (!payment) {
      requireMatch(n > last)
      break
    }
    const paymentId = id(payment.id)
    const total = numeric(payment.amount)
    const orders = paymentOrders(payment)
    const paid = ids(payment.reconciledInvoiceIds)
    const expected = history.get(n)
    requireMatch(!seen.has(paymentId) && inOrderScope(payment, scope) && total > 0 &&
      tag(payment.paymentType) === "inbound" && tag(payment.partnerType) === "customer" &&
      id(payment.partnerId) === partnerId && id(payment.currencyId) === currencyId &&
      !ids(payment.reconciledBillIds).length && ["notpaid", "paid"].includes(tag(payment.state)))
    seen.add(paymentId)
    if (expected) {
      requireMatch(paymentId === id(expected.id) && total === numeric(expected.amount) &&
        JSON.stringify(orders) === JSON.stringify(paymentOrders(expected)) &&
        tag(payment.state) === tag(expected.state) && samePrefix(paid, ids(expected.reconciledInvoiceIds)))
    } else evidence.push(payment)
    let remaining = total
    if (orders) {
      const touched = checkShares(orders, total)
      const part = orders.find(p => id(p.orderId) === orderId)
      requireMatch(part && part.sequence === n && (!paid.length || samePrefix(touched, paid)))
      const open = [...balances].filter(([, value]) => value > 0)
      requireMatch(open.every(([key, value], i) => part.balances[i]?.[0] === String(key) && near(part.balances[i][1], value)))
      for (const [key, value] of part.balances.slice(open.length)) {
        requireMatch(!balances.has(id(key)))
        balances.set(id(key), value)
      }
      remaining = part.amount ?? orderBalance(part)
    }
    if (!paid.length) {
      requireMatch(n >= last)
      break
    }
    requireMatch(tag(payment.state) === "paid")
    let count = 0
    for (const [key, value] of balances) {
      if (!remaining) break
      if (!value) continue
      if (!orders) requireMatch(paid[count++] === key)
      const used = Math.min(value, remaining)
      balances.set(key, money(value - used))
      remaining = money(remaining - used)
    }
    // A later order receipt may also cover newly issued invoices.
    if (!orders) requireMatch(remaining > 0 ? paid.length > count : paid.length === count)
    if (n >= last && ![...balances.values()].some(value => value > 0)) break
  }
  for (const [key, outstanding] of balances) {
    const { data: bill } = await read("account-moves", key)
    requireMatch(bill && inOrderScope(bill, scope) && id(bill.id) === key &&
      id(bill.saleOrderId) === orderId && id(bill.partnerId) === partnerId &&
      id(bill.currencyId) === currencyId && tag(bill.moveType) === "outinvoice" && tag(bill.state) === "posted" &&
      near(numeric(bill.amountResidual), outstanding))
    evidence.push(bill)
  }
}

// Keep the full snapshot for concurrency checks, but reconcile only the
// invoices touched by this payment in the reviewed order.
export function checkShares(orders: Share[], total: number) {
  requireMatch(Array.isArray(orders) && orders.length >= 2 && orders.length <= 12)
  ids(orders.map(part => part.orderId))
  ids(orders.flatMap(part => part.balances.map(([key]) => key)))
  const applied: bigint[] = []
  for (const part of orders) {
    requireMatch(Number.isInteger(part.sequence) && part.sequence >= 1 && part.sequence <= 64 &&
      (part.amount === undefined || Number.isFinite(part.amount)) &&
      part.balances.length && part.balances.every(([, n]) => Number.isFinite(n) && n > 0))
    const balance = orderBalance(part)
    let remaining = part.amount ?? balance
    validPayment(remaining, balance)
    if (part.sequence === 64 && remaining !== balance) throw new Error("The final receipt must clear the balance.")
    for (const [key, outstanding] of part.balances) {
      if (remaining <= 0) break
      applied.push(id(key))
      remaining = money(remaining - outstanding)
    }
  }
  requireMatch(combinedTotal(orders) === total)
  return applied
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
