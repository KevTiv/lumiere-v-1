import { accountMoveHref, accountPaymentHref, saleOrderHref, stockPickingHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stateName, type OrderToCashScope } from "./order-to-cash"

/** A wire ID or relation as received: always parsed strictly, never trusted as typed. */
type Raw = unknown
/** Fields every linked record is read through, in both projection spellings. */
interface ScopedRow {
  readonly id?: Raw
  readonly organizationId?: Raw
  readonly organization_id?: Raw
  readonly companyId?: Raw
  readonly company_id?: Raw
  readonly name?: Raw
  readonly reference?: Raw
}
interface PurchaseOrderRow extends ScopedRow {
  readonly invoiceIds?: Raw
  readonly invoice_ids?: Raw
}
interface PickingRow extends ScopedRow {
  readonly purchaseId?: Raw
  readonly purchase_id?: Raw
  readonly isReturn?: Raw
  readonly is_return?: Raw
  readonly state?: Raw
}
interface ProposalRow extends ScopedRow {
  readonly saleOrderId?: Raw
  readonly sale_order_id?: Raw
}
interface BillingRunRow extends ScopedRow {
  readonly subscriptionId?: Raw
  readonly subscription_id?: Raw
  readonly invoiceMoveId?: Raw
  readonly invoice_move_id?: Raw
}
interface InvoiceRow extends ScopedRow {
  readonly moveType?: Raw
  readonly move_type?: Raw
  readonly state?: Raw
}
interface PaymentRow extends ScopedRow {
  readonly state?: Raw
  readonly reconciledInvoiceIds?: Raw
  readonly reconciled_invoice_ids?: Raw
}
export interface ExpenseSheetRow extends ScopedRow {
  readonly state?: Raw
  readonly accountMoveId?: Raw
  readonly account_move_id?: Raw
  readonly reimbursementMoveId?: Raw
  readonly reimbursement_move_id?: Raw
  readonly rebillMoveId?: Raw
  readonly rebill_move_id?: Raw
}
export interface ExpenseRow extends ScopedRow {
  readonly state?: Raw
  readonly sheetId?: Raw
  readonly sheet_id?: Raw
}
export type CrossRecordSourceStatus = "ready" | "loading" | "denied" | "error" | "partial"
export type CrossRecordLink = {
  id: string
  kind: "receipt" | "bill" | "invoice" | "payment" | "order" | "journal" | "reimbursement" | "rebill"
  href: string
  label: string
}
export type CrossRecordLinks =
  | { status: "ready"; links: CrossRecordLink[]; paymentNotice?: { status: "unavailable" | "invariant_failure"; reason: string } }
  | { status: "unavailable" | "invariant_failure"; links: []; reason: string }

const scoped = (row: ScopedRow, scope: OrderToCashScope) =>
  parseStrictU64(row.organizationId ?? row.organization_id) === scope.organizationId &&
  parseStrictU64(row.companyId ?? row.company_id) === scope.companyId
const unavailable = (reason: string): CrossRecordLinks => ({ status: "unavailable", links: [], reason })
const invariant = (reason: string): CrossRecordLinks => ({ status: "invariant_failure", links: [], reason })

function ids(value: unknown): bigint[] | undefined {
  if (!Array.isArray(value)) return undefined
  const parsed = value.map(parseStrictU64)
  return parsed.every((id): id is bigint => id != null) ? parsed : undefined
}

/** Keep only requested rows. Null marks ambiguity so callers can fail in reference order. */
function scopedTargets<Row extends ScopedRow>(
  requested: ReadonlySet<bigint>, rows: readonly Row[], scope: OrderToCashScope,
): Map<bigint, Row | null> {
  const matches = new Map<bigint, Row | null>()
  if (!requested.size) return matches
  for (const row of rows) {
    const id = parseStrictU64(row.id)
    if (id == null || !requested.has(id) || !scoped(row, scope)) continue
    matches.set(id, matches.has(id) ? null : row)
  }
  return matches
}

function recordLink(
  row: ScopedRow, id: bigint, kind: CrossRecordLink["kind"], href: (id: bigint) => string,
): CrossRecordLink {
  return { id: String(id), kind, href: href(id), label: String(row.name ?? row.reference ?? `${kind} #${id}`) }
}

/** Exact parent-owned IDs, never position, document name, partner or date correlation. */
function targets(
  references: readonly bigint[], rows: readonly ScopedRow[], scope: OrderToCashScope,
  kind: CrossRecordLink["kind"], href: (id: bigint) => string,
): CrossRecordLinks {
  const requested = new Set(references)
  if (requested.size !== references.length) return invariant("Duplicate canonical relation IDs")
  const matches = scopedTargets(requested, rows, scope)
  const links: CrossRecordLink[] = []
  for (const id of references) {
    const row = matches.get(id)
    if (row === null) return invariant(`Multiple canonical records for ${kind} #${id}`)
    if (!row) return unavailable(`Canonical ${kind} #${id} is not available in this scope`)
    links.push(recordLink(row, id, kind, href))
  }
  return { status: "ready", links }
}

/** Receipt cardinality is 0..N (including backorders); every exact child is linked. */
export function purchaseOrderReceiptLinks(parent: PurchaseOrderRow, scope: OrderToCashScope, pickings: readonly PickingRow[]): CrossRecordLinks {
  const id = parseStrictU64(parent.id)
  if (id == null || !scoped(parent, scope)) return unavailable("Purchase order is outside the current scope")
  const receipts = pickings.filter((row) =>
    scoped(row, scope) && parseStrictU64(row.purchaseId ?? row.purchase_id) === id &&
    (row.isReturn ?? row.is_return) !== true && !["cancel", "cancelled"].includes(stateName(row.state)),
  )
  const receiptIds = ids(receipts.map((row) => row.id))
  if (receiptIds == null) return invariant("Receipt has no canonical ID")
  return targets(receiptIds, receipts, scope, "receipt", stockPickingHref)
}

export function purchaseOrderBillLinks(parent: PurchaseOrderRow, scope: OrderToCashScope, moves: readonly ScopedRow[]): CrossRecordLinks {
  if (parseStrictU64(parent.id) == null || !scoped(parent, scope)) return unavailable("Purchase order is outside the current scope")
  const billIds = ids(parent.invoiceIds ?? parent.invoice_ids)
  if (billIds == null) return unavailable("Purchase order invoice relation is unavailable")
  return targets(billIds, moves, scope, "bill", accountMoveHref)
}

export function purchaseOrderLinks(parent: PurchaseOrderRow, scope: OrderToCashScope, pickings: readonly PickingRow[], moves: readonly ScopedRow[]): CrossRecordLinks {
  const receiptLinks = purchaseOrderReceiptLinks(parent, scope, pickings)
  if (receiptLinks.status !== "ready") return receiptLinks
  const billLinks = purchaseOrderBillLinks(parent, scope, moves)
  return billLinks.status === "ready" ? { status: "ready", links: [...receiptLinks.links, ...billLinks.links] } : billLinks
}

/** A proposal owns at most one sale order. A missing referenced target is not “none”. */
export function proposalOrderLinks(parent: ProposalRow, scope: OrderToCashScope, orders: readonly ScopedRow[]): CrossRecordLinks {
  if (!scoped(parent, scope)) return unavailable("Proposal is outside the current scope")
  if (!("saleOrderId" in parent) && !("sale_order_id" in parent)) return unavailable("Proposal sale order relation is unavailable")
  const raw = parent.saleOrderId ?? parent.sale_order_id
  const id = parseStrictU64(raw)
  if (id == null) {
    if (raw == null || (typeof raw === "object" && "none" in raw)) return { status: "ready", links: [] }
    return invariant("Invalid proposal sale order relation")
  }
  return targets([id], orders, scope, "order", saleOrderHref)
}

/** Billing runs expose the exact invoice relation; subscriptions' default projection does not. */
export function subscriptionRecordLinks(parent: ScopedRow, scope: OrderToCashScope, runs: readonly BillingRunRow[], moves: readonly InvoiceRow[], payments: readonly PaymentRow[] | undefined): CrossRecordLinks {
  if (!scoped(parent, scope)) return unavailable("Subscription is outside the current scope")
  const subscriptionId = parseStrictU64(parent.id)
  if (subscriptionId == null) return invariant("Subscription has no canonical ID")
  const relatedRuns = runs.filter((run) => scoped(run, scope) &&
    parseStrictU64(run.subscriptionId ?? run.subscription_id) === subscriptionId)
  const invoiceIds = ids(relatedRuns.map((run) => run.invoiceMoveId ?? run.invoice_move_id))
  if (invoiceIds == null) return unavailable("Billing run invoice relation is unavailable")
  // Several exact billing runs may name the same invoice; target rows must still be unique.
  const uniqueInvoiceIds = new Set(invoiceIds)
  const matches = scopedTargets(uniqueInvoiceIds, moves, scope)
  const resolvedInvoiceIds = new Set<bigint>()
  const invoices: CrossRecordLinks = { status: "ready", links: [] }
  for (const id of uniqueInvoiceIds) {
    const move = matches.get(id)
    if (move === null) return invariant(`Multiple canonical records for invoice #${id}`)
    if (!move || stateName(move.moveType ?? move.move_type) !== "outinvoice") {
      return unavailable(`Canonical invoice #${id} is not available in this scope`)
    }
    if (["cancel", "cancelled"].includes(stateName(move.state))) continue
    resolvedInvoiceIds.add(id)
    invoices.links.push(recordLink(move, id, "invoice", accountMoveHref))
  }
  const paymentUnavailable = (reason: string): CrossRecordLinks => ({
    ...invoices, paymentNotice: { status: "unavailable", reason },
  })
  if (payments == null) return paymentUnavailable("Payment records are unavailable")
  const relatedPayments: PaymentRow[] = []
  for (const row of payments) {
    if (!scoped(row, scope)) continue
    const reconciled = ids(row.reconciledInvoiceIds ?? row.reconciled_invoice_ids)
    if (reconciled == null) return paymentUnavailable("Payment invoice relation is unavailable")
    if (new Set(reconciled).size !== reconciled.length) {
      return { ...invoices, paymentNotice: { status: "invariant_failure", reason: "Duplicate payment invoice relation IDs" } }
    }
    if (stateName(row.state) === "paid" && reconciled.some((id) => resolvedInvoiceIds.has(id))) relatedPayments.push(row)
  }
  const paymentIds = ids(relatedPayments.map((row) => row.id))
  const paymentLinks = paymentIds == null
    ? invariant("Payment has no canonical ID")
    : targets(paymentIds, relatedPayments, scope, "payment", accountPaymentHref)
  return paymentLinks.status === "ready"
    ? { status: "ready", links: [...invoices.links, ...paymentLinks.links] }
    : { ...invoices, paymentNotice: { status: paymentLinks.status, reason: paymentLinks.reason } }
}

function optionalId(raw: Raw): { status: "none" } | { status: "id"; id: bigint } | { status: "invalid" } {
  const parsed = parseStrictU64(raw)
  if (parsed != null) return { status: "id", id: parsed }
  if (raw == null || raw === "" || (typeof raw === "object" && "none" in raw)) return { status: "none" }
  return { status: "invalid" }
}

function sourceUnavailable(status: CrossRecordSourceStatus | undefined, label: string): CrossRecordLinks | null {
  if (status === "denied") return unavailable(`Access to linked ${label} is denied`)
  if (status === "loading") return unavailable(`Linked ${label} are loading`)
  if (status === "error" || status === "partial") return unavailable(`Linked ${label} are unavailable`)
  return null
}

/** Canonical accounting journal entries produced by an expense report, gated by scope and move access. */
export function expenseSheetJournalLinks(
  sheet: ExpenseSheetRow,
  scope: OrderToCashScope,
  moves: readonly ScopedRow[] | undefined,
  access?: { moves?: CrossRecordSourceStatus },
): CrossRecordLinks {
  if (parseStrictU64(sheet.id) == null || !scoped(sheet, scope)) {
    return unavailable("Expense report is outside the current scope")
  }
  const fields: ReadonlyArray<{ kind: "journal" | "reimbursement" | "rebill"; raw: Raw }> = [
    { kind: "journal", raw: sheet.accountMoveId ?? sheet.account_move_id },
    { kind: "reimbursement", raw: sheet.reimbursementMoveId ?? sheet.reimbursement_move_id },
    { kind: "rebill", raw: sheet.rebillMoveId ?? sheet.rebill_move_id },
  ]
  const references: Array<{ kind: "journal" | "reimbursement" | "rebill"; id: bigint }> = []
  for (const field of fields) {
    const parsed = optionalId(field.raw)
    if (parsed.status === "invalid") return invariant("Invalid expense report journal relation")
    if (parsed.status === "id") references.push({ kind: field.kind, id: parsed.id })
  }
  const sheetState = stateName(sheet.state)
  const expectsJournal = sheetState === "posted" || sheetState === "done"
  if (references.length === 0) {
    if (expectsJournal) {
      const blocked = sourceUnavailable(access?.moves, "journal entries")
      if (blocked) return blocked
      return unavailable("Posted expense report journal relation is unavailable")
    }
    return { status: "ready", links: [] }
  }
  const blocked = sourceUnavailable(access?.moves, "journal entries")
  if (blocked) return blocked
  if (moves == null) return unavailable("Linked journal entries are unavailable")
  const links: CrossRecordLink[] = []
  for (const ref of references) {
    const resolved = targets([ref.id], moves, scope, ref.kind, accountMoveHref)
    if (resolved.status !== "ready") return resolved
    links.push(...resolved.links)
  }
  return { status: "ready", links }
}

/** An expense opens its canonical journal entries only through its scoped parent expense report. */
export function expenseJournalLinks(
  expense: ExpenseRow,
  scope: OrderToCashScope,
  sheets: readonly ExpenseSheetRow[] | undefined,
  moves: readonly ScopedRow[] | undefined,
  access?: { sheets?: CrossRecordSourceStatus; moves?: CrossRecordSourceStatus },
): CrossRecordLinks {
  if (parseStrictU64(expense.id) == null || !scoped(expense, scope)) {
    return unavailable("Expense is outside the current scope")
  }
  if (!("sheetId" in expense) && !("sheet_id" in expense)) {
    return unavailable("Expense report relation is unavailable")
  }
  const sheetRef = optionalId(expense.sheetId ?? expense.sheet_id)
  if (sheetRef.status === "invalid") return invariant("Invalid expense report relation")
  if (sheetRef.status === "none") return { status: "ready", links: [] }
  const blockedSheets = sourceUnavailable(access?.sheets, "expense reports")
  if (blockedSheets) return blockedSheets
  if (sheets == null) return unavailable("Linked expense reports are unavailable")
  const matches = sheets.filter((row) => parseStrictU64(row.id) === sheetRef.id && scoped(row, scope))
  if (matches.length > 1) return invariant(`Multiple canonical records for expense report #${sheetRef.id}`)
  if (matches.length === 0) return unavailable(`Canonical expense report #${sheetRef.id} is not available in this scope`)
  return expenseSheetJournalLinks(matches[0]!, scope, moves, { moves: access?.moves })
}
