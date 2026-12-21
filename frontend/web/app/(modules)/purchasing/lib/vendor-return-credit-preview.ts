/**
 * Pure bill-linked proportional vendor-credit preview calculator (FIN-03).
 *
 * Mirrors `spacetimedb/src/purchasing/vendor_return_credit.rs`:
 * - Links purchase return lines to canonical posted vendor bill lines.
 * - Derives proportional net and tax credits exclusively from posted bill
 *   amounts and account identities (no statutory/regulatory recalculation).
 * - Enforces cumulative repeat-return caps with exact final-return remainder absorption.
 * - Fails closed for manual review on ambiguous or incomplete legacy records.
 */

export const QTY_EPSILON = 1e-6
export const PRICE_EPSILON = 1e-6

export type ScalarLike = string | number | bigint | null | undefined

export interface PurchaseReturnSummaryRow {
  id?: ScalarLike
  name?: string | null
  purchaseOrderId?: ScalarLike
  purchase_order_id?: ScalarLike
  partnerId?: ScalarLike
  partner_id?: ScalarLike
  state?: string | null
  creditMoveId?: ScalarLike
  credit_move_id?: ScalarLike
}

export interface PurchaseReturnLineRow {
  id?: ScalarLike
  purchaseReturnId?: ScalarLike
  purchase_return_id?: ScalarLike
  purchaseOrderLineId?: ScalarLike
  purchase_order_line_id?: ScalarLike
  productId?: ScalarLike
  product_id?: ScalarLike
  productUom?: ScalarLike
  product_uom?: ScalarLike
  productUomQty?: number | null
  product_uom_qty?: number | null
  priceUnit?: number | null
  price_unit?: number | null
  toRefund?: boolean | null
  to_refund?: boolean | null
}

export interface PurchaseOrderSummaryRow {
  id?: ScalarLike
  name?: string | null
  partnerId?: ScalarLike
  partner_id?: ScalarLike
  invoiceIds?: readonly ScalarLike[] | null
  invoice_ids?: readonly ScalarLike[] | null
}

export interface PurchaseOrderLineSummaryRow {
  id?: ScalarLike
  orderId?: ScalarLike
  order_id?: ScalarLike
  productId?: ScalarLike
  product_id?: ScalarLike
  productUom?: ScalarLike
  product_uom?: ScalarLike
  priceUnit?: number | null
  price_unit?: number | null
  qtyReceived?: number | null
  qty_received?: number | null
  qtyInvoiced?: number | null
  qty_invoiced?: number | null
  invoiceLines?: readonly ScalarLike[] | null
  invoice_lines?: readonly ScalarLike[] | null
}

export interface TaggedEnumLike {
  tag?: string
}

export interface AccountMoveSummaryRow {
  id?: ScalarLike
  name?: string | null
  ref?: string | null
  ref_?: string | null
  moveType?: string | TaggedEnumLike | null
  move_type?: string | TaggedEnumLike | null
  state?: string | TaggedEnumLike | null
  journalId?: ScalarLike
  journal_id?: ScalarLike
  partnerId?: ScalarLike
  partner_id?: ScalarLike
  currencyId?: ScalarLike
  currency_id?: ScalarLike
  companyCurrencyId?: ScalarLike
  company_currency_id?: ScalarLike
  amountTax?: number | null
  amount_tax?: number | null
  metadata?: string | null
}

export interface AccountMoveLineSummaryRow {
  id?: ScalarLike
  moveId?: ScalarLike
  move_id?: ScalarLike
  accountId?: ScalarLike
  account_id?: ScalarLike
  accountInternalType?: string | null
  account_internal_type?: string | null
  name?: string | null
  quantity?: number | null
  priceUnit?: number | null
  price_unit?: number | null
  discount?: number | null
  priceSubtotal?: number | null
  price_subtotal?: number | null
  priceTotal?: number | null
  price_total?: number | null
  debit?: number | null
  credit?: number | null
  taxBaseAmount?: number | null
  tax_base_amount?: number | null
  taxLineId?: ScalarLike
  tax_line_id?: ScalarLike
  taxGroupId?: ScalarLike
  tax_group_id?: ScalarLike
  taxIds?: readonly ScalarLike[] | null
  tax_ids?: readonly ScalarLike[] | null
  excludeFromInvoiceTab?: boolean | null
  exclude_from_invoice_tab?: boolean | null
  productId?: ScalarLike
  product_id?: ScalarLike
  productUomId?: ScalarLike
  product_uom_id?: ScalarLike
}

export interface CurrencyPrecisionRow {
  id?: ScalarLike
  code?: string | null
  decimalPlaces?: number | null
  decimal_places?: number | null
}

export interface CandidateBillOption {
  billId: string
  billName: string
}

export type VendorCreditBlockCode =
  | "return_not_found"
  | "return_not_confirmed"
  | "already_credited"
  | "no_refundable_lines"
  | "missing_source_purchase_order"
  | "no_posted_bill"
  | "missing_bill_line_provenance"
  | "ambiguous_bill_line_linkage"
  | "multiple_source_bills"
  | "ambiguous_or_missing_payable_account"
  | "missing_expense_account"
  | "ambiguous_or_missing_tax_split"
  | "bill_line_economics_mismatch"
  | "ambiguous_prior_vendor_credit"
  | "return_quantity_exceeds_remaining"
  | "return_amount_exceeds_remaining"
  | "invalid_numeric_evidence"

export interface PreviewCreditTaxLine {
  taxId: string
  taxGroupId: string | null
  taxAccountId: string
  name: string
  amountDocMinor: number
  amountDoc: number
  baseDoc: number
}

export interface PreviewCreditExpenseLine {
  purchaseReturnLineId: string
  purchaseOrderLineId: string | null
  sourceBillLineId: string
  productId: string
  expenseAccountId: string
  billedQuantity: number
  priorCreditedQuantity: number
  returnQuantity: number
  priceUnit: number
  subtotalDocMinor: number
  subtotalDoc: number
  taxDocMinor: number
  taxDoc: number
  totalDoc: number
  isFinalReturn: boolean
}

export interface VendorCreditPreviewPlan {
  sourceBillId: string
  sourceBillName: string
  journalId: string
  currencyId: string
  currencyCode: string | null
  currencyDecimals: number
  payableAccountId: string
  expenseLines: PreviewCreditExpenseLine[]
  taxLines: PreviewCreditTaxLine[]
  amountUntaxedDocMinor: number
  amountTaxDocMinor: number
  amountTotalDocMinor: number
  amountUntaxedDoc: number
  amountTaxDoc: number
  amountTotalDoc: number
}

export type VendorCreditPreviewResult =
  | { status: "ready"; plan: VendorCreditPreviewPlan }
  | {
      status: "blocked"
      reasonCode: VendorCreditBlockCode
      message: string
      candidateBills?: CandidateBillOption[]
    }

export interface VendorCreditPreviewInput {
  purchaseReturnId: string
  sourceBillId?: string | null
  purchaseReturns: readonly PurchaseReturnSummaryRow[]
  purchaseReturnLines: readonly PurchaseReturnLineRow[]
  purchaseOrders: readonly PurchaseOrderSummaryRow[]
  purchaseOrderLines: readonly PurchaseOrderLineSummaryRow[]
  accountMoves: readonly AccountMoveSummaryRow[]
  accountMoveLines: readonly AccountMoveLineSummaryRow[]
  currencies: readonly CurrencyPrecisionRow[]
}

interface ParsedTaxSplit {
  taxId: string
  taxGroupId: string | null
  taxAccountId: string
  sourceTaxLineId: string
  name: string
  taxAmountDocMinor: number
}

interface ParsedBillLine {
  billId: string
  billLineId: string
  productId: string | null
  productUomId: string | null
  expenseAccountId: string
  quantity: number
  priceUnit: number
  discount: number
  subtotalDocMinor: number
  taxIds: string[]
  taxSplits: ParsedTaxSplit[]
}

interface ParsedPostedBill {
  billId: string
  billName: string
  journalId: string
  partnerId: string
  currencyId: string
  currencyCode: string | null
  currencyDecimals: number
  payableAccountId: string
  expenseLines: ParsedBillLine[]
}

interface PriorLineUsage {
  quantity: number
  subtotalDocMinor: number
  taxDocMinorByTaxId: Map<string, number>
}

interface PersistedTaxAllocationJson {
  tax_id?: number
  amount_doc_minor?: number
}

interface PersistedLineAllocationJson {
  source_bill_line_id?: number
  quantity?: number
  subtotal_doc_minor?: number
  taxes?: PersistedTaxAllocationJson[]
}

interface PersistedCreditMetadataJson {
  vendor_return_credit_version?: number
  source_bill_id?: number
  reversed_entry_id?: number
  line_allocations?: PersistedLineAllocationJson[]
}

function idStr(value: ScalarLike): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "bigint") return value > 0n ? value.toString() : null
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? String(Math.trunc(value)) : null
  const trimmed = String(value).trim()
  if (!/^\d+$/.test(trimmed) || trimmed === "0") return null
  return trimmed
}

function enumTagLower(value: string | TaggedEnumLike | null | undefined): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value.trim().toLowerCase()
  return typeof value.tag === "string" ? value.tag.trim().toLowerCase() : ""
}

function toMinorUnits(amount: number, decimals: number): number | null {
  if (!Number.isFinite(amount) || decimals < 0 || decimals > 6) return null
  const scale = 10 ** decimals
  const scaled = amount * scale
  const rounded = Math.round(scaled)
  if (Math.abs(scaled - rounded) > 1e-6) return null
  return rounded
}

function minorToMajor(minor: number, decimals: number): number {
  const scale = 10 ** decimals
  return minor / scale
}

function proportionalMinor(
  originalMinor: number,
  priorMinor: number,
  billedQty: number,
  priorQty: number,
  returnQty: number,
): { creditMinor: number; isFinal: boolean } | null {
  if (originalMinor < 0 || priorMinor < 0) return null
  if (!Number.isFinite(billedQty) || billedQty <= 0 || !Number.isFinite(priorQty) || priorQty < 0) {
    return null
  }
  if (!Number.isFinite(returnQty) || returnQty <= 0) return null
  const remainingQty = billedQty - priorQty
  if (returnQty > remainingQty + QTY_EPSILON) return null
  const remainingMinor = originalMinor - priorMinor
  if (remainingMinor < 0) return null

  const isFinal = Math.abs(remainingQty - returnQty) <= QTY_EPSILON
  if (isFinal) {
    return { creditMinor: remainingMinor, isFinal: true }
  }
  const cumulativeQty = Math.min(priorQty + returnQty, billedQty)
  const targetCumulative = Math.round(originalMinor * (cumulativeQty / billedQty))
  const delta = targetCumulative - priorMinor
  const creditMinor = Math.max(0, Math.min(remainingMinor, delta))
  return { creditMinor, isFinal: false }
}

function parsePostedBill(
  move: AccountMoveSummaryRow,
  moveLines: readonly AccountMoveLineSummaryRow[],
  currencyById: ReadonlyMap<string, { code: string | null; decimals: number }>,
): { ok: true; bill: ParsedPostedBill } | { ok: false; code: VendorCreditBlockCode; message: string } {
  const billId = idStr(move.id)
  if (!billId) {
    return { ok: false, code: "invalid_numeric_evidence", message: "Posted vendor bill is missing an id." }
  }
  const billName = (move.name ?? "").trim() || `BILL/${billId}`
  const journalId = idStr(move.journalId ?? move.journal_id)
  const partnerId = idStr(move.partnerId ?? move.partner_id)
  const currencyId = idStr(move.currencyId ?? move.currency_id) ?? "1"
  const currencyInfo = currencyById.get(currencyId) ?? { code: null, decimals: 2 }
  const decimals = currencyInfo.decimals

  if (!journalId || !partnerId) {
    return {
      ok: false,
      code: "invalid_numeric_evidence",
      message: `Manual review required: posted bill ${billName} is missing journal or vendor identity.`,
    }
  }

  const payableAccounts = new Set<string>()
  let payableDocMinorTotal = 0

  interface RawTaxLine {
    lineId: string
    taxId: string
    taxGroupId: string | null
    accountId: string
    name: string
    amountDocMinor: number
    baseDocMinor: number
  }
  const taxLinesByTaxId = new Map<string, RawTaxLine>()
  const rawExpenseLines: AccountMoveLineSummaryRow[] = []

  for (const line of moveLines) {
    const lineId = idStr(line.id) ?? "0"
    const accountId = idStr(line.accountId ?? line.account_id)
    const internalType = String(line.accountInternalType ?? line.account_internal_type ?? "").toLowerCase()
    const isPayable = internalType === "payable"

    if (isPayable) {
      if (!accountId) {
        return {
          ok: false,
          code: "ambiguous_or_missing_payable_account",
          message: `Manual review required: posted bill ${billName} payable line ${lineId} has no account identity.`,
        }
      }
      payableAccounts.add(accountId)
      const pDoc = toMinorUnits(Math.abs(Number(line.priceTotal ?? line.price_total ?? line.credit ?? 0)), decimals)
      if (pDoc === null || pDoc <= 0) {
        return {
          ok: false,
          code: "ambiguous_or_missing_payable_account",
          message: `Manual review required: posted bill ${billName} payable line ${lineId} has invalid amount.`,
        }
      }
      payableDocMinorTotal += pDoc
      continue
    }

    const taxLineId = idStr(line.taxLineId ?? line.tax_line_id)
    const taxGroupId = idStr(line.taxGroupId ?? line.tax_group_id)
    if (taxLineId !== null || taxGroupId !== null) {
      if (!taxLineId) {
        return {
          ok: false,
          code: "ambiguous_or_missing_tax_split",
          message: `Manual review required: posted bill ${billName} tax line ${lineId} lacks tax_line_id.`,
        }
      }
      if (!accountId) {
        return {
          ok: false,
          code: "ambiguous_or_missing_tax_split",
          message: `Manual review required: posted bill ${billName} tax line ${lineId} lacks a posted tax account.`,
        }
      }
      if (taxLinesByTaxId.has(taxLineId)) {
        return {
          ok: false,
          code: "ambiguous_or_missing_tax_split",
          message: `Manual review required: posted bill ${billName} has multiple tax lines for tax ${taxLineId}.`,
        }
      }
      const amountDocMinor = toMinorUnits(Number(line.priceTotal ?? line.price_total ?? line.debit ?? 0), decimals)
      const baseDocMinor = toMinorUnits(Number(line.taxBaseAmount ?? line.tax_base_amount ?? 0), decimals)
      if (amountDocMinor === null || amountDocMinor < 0 || baseDocMinor === null || baseDocMinor < 0) {
        return {
          ok: false,
          code: "ambiguous_or_missing_tax_split",
          message: `Manual review required: posted bill ${billName} tax line ${lineId} has invalid amounts.`,
        }
      }
      taxLinesByTaxId.set(taxLineId, {
        lineId,
        taxId: taxLineId,
        taxGroupId,
        accountId,
        name: (line.name ?? "").trim() || `Tax ${taxLineId}`,
        amountDocMinor,
        baseDocMinor,
      })
      continue
    }

    const excluded = Boolean(line.excludeFromInvoiceTab ?? line.exclude_from_invoice_tab)
    if (!excluded) {
      rawExpenseLines.push(line)
    }
  }

  if (payableAccounts.size !== 1) {
    return {
      ok: false,
      code: "ambiguous_or_missing_payable_account",
      message: `Manual review required: posted bill ${billName} has ${payableAccounts.size} payable accounts (expected 1).`,
    }
  }
  const payableAccountId = Array.from(payableAccounts)[0]

  const headerTaxMinor = toMinorUnits(Number(move.amountTax ?? move.amount_tax ?? 0), decimals) ?? 0
  if (headerTaxMinor > 0 && taxLinesByTaxId.size === 0) {
    return {
      ok: false,
      code: "ambiguous_or_missing_tax_split",
      message: `Manual review required: posted bill ${billName} reports tax without posted tax lines.`,
    }
  }

  rawExpenseLines.sort((a, b) => Number(idStr(a.id) ?? "0") - Number(idStr(b.id) ?? "0"))
  if (rawExpenseLines.length === 0) {
    return {
      ok: false,
      code: "invalid_numeric_evidence",
      message: `Manual review required: posted bill ${billName} has no expense lines.`,
    }
  }

  interface WorkingExpense {
    billLineId: string
    productId: string | null
    productUomId: string | null
    expenseAccountId: string
    quantity: number
    priceUnit: number
    discount: number
    subtotalDocMinor: number
    lineTaxDocMinor: number
    taxIds: string[]
    splits: ParsedTaxSplit[]
  }

  const workingExpenses: WorkingExpense[] = []
  let sumExpenseDocMinor = 0

  for (const raw of rawExpenseLines) {
    const billLineId = idStr(raw.id) ?? "0"
    const expenseAccountId = idStr(raw.accountId ?? raw.account_id)
    if (!expenseAccountId) {
      return {
        ok: false,
        code: "missing_expense_account",
        message: `Manual review required: posted bill ${billName} line ${billLineId} is missing an expense account.`,
      }
    }
    const quantity = Number(raw.quantity ?? 0)
    const priceUnit = Number(raw.priceUnit ?? raw.price_unit ?? 0)
    const discount = Number(raw.discount ?? 0)
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(priceUnit) || priceUnit < 0) {
      return {
        ok: false,
        code: "invalid_numeric_evidence",
        message: `Manual review required: posted bill ${billName} line ${billLineId} has invalid quantity or price.`,
      }
    }
    const subtotalDocMinor = toMinorUnits(Number(raw.priceSubtotal ?? raw.price_subtotal ?? raw.debit ?? 0), decimals)
    const totalDocMinor = toMinorUnits(
      Number(raw.priceTotal ?? raw.price_total ?? raw.priceSubtotal ?? raw.price_subtotal ?? 0),
      decimals,
    )
    if (subtotalDocMinor === null || totalDocMinor === null || subtotalDocMinor < 0 || totalDocMinor < subtotalDocMinor) {
      return {
        ok: false,
        code: "invalid_numeric_evidence",
        message: `Manual review required: posted bill ${billName} line ${billLineId} has invalid subtotal/total.`,
      }
    }
    const lineTaxDocMinor = totalDocMinor - subtotalDocMinor
    const rawTaxIds = raw.taxIds ?? raw.tax_ids ?? []
    const taxIds = rawTaxIds.map((id) => idStr(id)).filter((id): id is string => id !== null)
    const uniqueTaxIds = new Set(taxIds)
    if (uniqueTaxIds.size !== taxIds.length) {
      return {
        ok: false,
        code: "ambiguous_or_missing_tax_split",
        message: `Manual review required: posted bill ${billName} line ${billLineId} has duplicate tax IDs.`,
      }
    }
    for (const taxId of taxIds) {
      if (!taxLinesByTaxId.has(taxId)) {
        return {
          ok: false,
          code: "ambiguous_or_missing_tax_split",
          message: `Manual review required: posted bill ${billName} line ${billLineId} references tax ${taxId} with no posted tax line.`,
        }
      }
    }
    if (taxIds.length === 0 && lineTaxDocMinor !== 0) {
      return {
        ok: false,
        code: "ambiguous_or_missing_tax_split",
        message: `Manual review required: posted bill ${billName} line ${billLineId} has tax amount without tax_ids.`,
      }
    }

    sumExpenseDocMinor += subtotalDocMinor
    workingExpenses.push({
      billLineId,
      productId: idStr(raw.productId ?? raw.product_id),
      productUomId: idStr(raw.productUomId ?? raw.product_uom_id),
      expenseAccountId,
      quantity,
      priceUnit,
      discount,
      subtotalDocMinor,
      lineTaxDocMinor,
      taxIds,
      splits: [],
    })
  }

  let sumTaxDocMinor = 0
  for (const [taxId, taxLine] of taxLinesByTaxId.entries()) {
    sumTaxDocMinor += taxLine.amountDocMinor
    const matching = workingExpenses.filter((exp) => exp.taxIds.includes(taxId))
    if (matching.length === 0) {
      return {
        ok: false,
        code: "ambiguous_or_missing_tax_split",
        message: `Manual review required: posted bill ${billName} tax line ${taxLine.lineId} is not linked to any expense line.`,
      }
    }
    const sumBase = matching.reduce((acc, exp) => acc + exp.subtotalDocMinor, 0)
    if (sumBase <= 0 || (taxLine.baseDocMinor > 0 && Math.abs(taxLine.baseDocMinor - sumBase) > 1)) {
      return {
        ok: false,
        code: "ambiguous_or_missing_tax_split",
        message: `Manual review required: posted bill ${billName} tax line ${taxLine.lineId} base disagrees with expense lines.`,
      }
    }
    let allocatedSoFar = 0
    let cumulativeBase = 0
    matching.forEach((exp, idx) => {
      cumulativeBase += exp.subtotalDocMinor
      const share =
        idx === matching.length - 1
          ? taxLine.amountDocMinor - allocatedSoFar
          : Math.max(
              0,
              Math.min(
                taxLine.amountDocMinor - allocatedSoFar,
                Math.round(taxLine.amountDocMinor * (cumulativeBase / sumBase)) - allocatedSoFar,
              ),
            )
      allocatedSoFar += share
      exp.splits.push({
        taxId,
        taxGroupId: taxLine.taxGroupId,
        taxAccountId: taxLine.accountId,
        sourceTaxLineId: taxLine.lineId,
        name: taxLine.name,
        taxAmountDocMinor: share,
      })
    })
  }

  const tolerance = workingExpenses.length === 1 ? 0 : 1
  for (const exp of workingExpenses) {
    const allocatedTax = exp.splits.reduce((acc, split) => acc + split.taxAmountDocMinor, 0)
    if (Math.abs(allocatedTax - exp.lineTaxDocMinor) > tolerance) {
      return {
        ok: false,
        code: "ambiguous_or_missing_tax_split",
        message: `Manual review required: posted bill ${billName} line ${exp.billLineId} tax split disagrees with line total.`,
      }
    }
  }

  if (sumExpenseDocMinor + sumTaxDocMinor !== payableDocMinorTotal) {
    return {
      ok: false,
      code: "ambiguous_or_missing_tax_split",
      message: `Manual review required: posted bill ${billName} document amounts do not balance.`,
    }
  }

  return {
    ok: true,
    bill: {
      billId,
      billName,
      journalId,
      partnerId,
      currencyId,
      currencyCode: currencyInfo.code,
      currencyDecimals: decimals,
      payableAccountId,
      expenseLines: workingExpenses.map((exp) => ({
        billId,
        billLineId: exp.billLineId,
        productId: exp.productId,
        productUomId: exp.productUomId,
        expenseAccountId: exp.expenseAccountId,
        quantity: exp.quantity,
        priceUnit: exp.priceUnit,
        discount: exp.discount,
        subtotalDocMinor: exp.subtotalDocMinor,
        taxIds: exp.taxIds,
        taxSplits: exp.splits,
      })),
    },
  }
}

function loadPriorCredits(
  purchaseOrderId: string,
  postedBillIds: ReadonlySet<string>,
  purchaseReturns: readonly PurchaseReturnSummaryRow[],
  accountMoves: readonly AccountMoveSummaryRow[],
): { byBillLine: Map<string, PriorLineUsage>; ambiguousBills: Map<string, string> } {
  const byBillLine = new Map<string, PriorLineUsage>()
  const ambiguousBills = new Map<string, string>()

  const poCreditMoveIds = new Set<string>()
  for (const ret of purchaseReturns) {
    const poId = idStr(ret.purchaseOrderId ?? ret.purchase_order_id)
    const state = String(ret.state ?? "").toLowerCase()
    const creditMoveId = idStr(ret.creditMoveId ?? ret.credit_move_id)
    if (poId === purchaseOrderId && state !== "cancelled" && creditMoveId) {
      poCreditMoveIds.add(creditMoveId)
    }
  }

  for (const move of accountMoves) {
    if (enumTagLower(move.moveType ?? move.move_type) !== "inrefund") continue
    if (enumTagLower(move.state) === "cancelled") continue
    const moveId = idStr(move.id)
    if (!moveId) continue

    let parsed: PersistedCreditMetadataJson | null = null
    if (typeof move.metadata === "string" && move.metadata.trim().length > 0) {
      try {
        const raw: unknown = JSON.parse(move.metadata)
        if (raw !== null && typeof raw === "object") {
          parsed = raw as PersistedCreditMetadataJson
        }
      } catch {
        parsed = null
      }
    }

    if (
      parsed &&
      typeof parsed.vendor_return_credit_version === "number" &&
      parsed.vendor_return_credit_version > 0 &&
      typeof parsed.source_bill_id === "number" &&
      Array.isArray(parsed.line_allocations)
    ) {
      const sourceBillId = String(Math.trunc(parsed.source_bill_id))
      if (!postedBillIds.has(sourceBillId)) continue
      for (const alloc of parsed.line_allocations) {
        const billLineId = idStr(alloc.source_bill_line_id)
        if (!billLineId) continue
        const existing = byBillLine.get(billLineId) ?? {
          quantity: 0,
          subtotalDocMinor: 0,
          taxDocMinorByTaxId: new Map<string, number>(),
        }
        existing.quantity += Number(alloc.quantity ?? 0)
        existing.subtotalDocMinor += Number(alloc.subtotal_doc_minor ?? 0)
        for (const tax of alloc.taxes ?? []) {
          const taxId = idStr(tax.tax_id)
          if (!taxId) continue
          existing.taxDocMinorByTaxId.set(
            taxId,
            (existing.taxDocMinorByTaxId.get(taxId) ?? 0) + Number(tax.amount_doc_minor ?? 0),
          )
        }
        byBillLine.set(billLineId, existing)
      }
      continue
    }

    const legacyBillId = idStr(parsed?.source_bill_id ?? parsed?.reversed_entry_id)
    if (legacyBillId && postedBillIds.has(legacyBillId)) {
      ambiguousBills.set(legacyBillId, moveId)
      continue
    }

    if (poCreditMoveIds.has(moveId)) {
      for (const billId of postedBillIds) {
        ambiguousBills.set(billId, moveId)
      }
    }
  }

  return { byBillLine, ambiguousBills }
}

/**
 * Preview the exact proportional vendor credit for a confirmed purchase return.
 */
export function buildVendorCreditPreview(input: VendorCreditPreviewInput): VendorCreditPreviewResult {
  const targetReturnId = idStr(input.purchaseReturnId)
  if (!targetReturnId) {
    return {
      status: "blocked",
      reasonCode: "return_not_found",
      message: "Select a confirmed purchase return to preview its proportional vendor credit.",
    }
  }

  const purchaseReturn = input.purchaseReturns.find((row) => idStr(row.id) === targetReturnId)
  if (!purchaseReturn) {
    return {
      status: "blocked",
      reasonCode: "return_not_found",
      message: `Purchase return #${targetReturnId} could not be found.`,
    }
  }

  const existingCreditId = idStr(purchaseReturn.creditMoveId ?? purchaseReturn.credit_move_id)
  if (existingCreditId) {
    return {
      status: "blocked",
      reasonCode: "already_credited",
      message: `Purchase return already has linked vendor credit #${existingCreditId}.`,
    }
  }

  if (String(purchaseReturn.state ?? "").toLowerCase() !== "confirmed") {
    return {
      status: "blocked",
      reasonCode: "return_not_confirmed",
      message: "Purchase return must be confirmed before creating a vendor credit.",
    }
  }

  const refundLines = input.purchaseReturnLines
    .filter(
      (line) =>
        idStr(line.purchaseReturnId ?? line.purchase_return_id) === targetReturnId &&
        Boolean(line.toRefund ?? line.to_refund),
    )
    .sort((a, b) => Number(idStr(a.id) ?? "0") - Number(idStr(b.id) ?? "0"))

  if (refundLines.length === 0) {
    return {
      status: "blocked",
      reasonCode: "no_refundable_lines",
      message: "No purchase return lines are marked for refund.",
    }
  }

  const purchaseOrderId = idStr(purchaseReturn.purchaseOrderId ?? purchaseReturn.purchase_order_id)
  const partnerId = idStr(purchaseReturn.partnerId ?? purchaseReturn.partner_id)
  if (!purchaseOrderId) {
    return {
      status: "blocked",
      reasonCode: "missing_source_purchase_order",
      message: "Manual review required: purchase return has no source purchase order to resolve a posted vendor bill.",
    }
  }

  const sourcePo = input.purchaseOrders.find((po) => idStr(po.id) === purchaseOrderId)
  if (!sourcePo) {
    return {
      status: "blocked",
      reasonCode: "missing_bill_line_provenance",
      message: `Manual review required: source purchase order #${purchaseOrderId} was not found.`,
    }
  }

  const poInvoiceIds = new Set(
    (sourcePo.invoiceIds ?? sourcePo.invoice_ids ?? [])
      .map((id) => idStr(id))
      .filter((id): id is string => id !== null),
  )

  const currencyById = new Map<string, { code: string | null; decimals: number }>()
  for (const c of input.currencies) {
    const cid = idStr(c.id)
    if (!cid) continue
    currencyById.set(cid, {
      code: c.code ?? null,
      decimals: Number(c.decimalPlaces ?? c.decimal_places ?? 2),
    })
  }

  const linesByMoveId = new Map<string, AccountMoveLineSummaryRow[]>()
  for (const ml of input.accountMoveLines) {
    const moveId = idStr(ml.moveId ?? ml.move_id)
    if (!moveId) continue
    const list = linesByMoveId.get(moveId) ?? []
    list.push(ml)
    linesByMoveId.set(moveId, list)
  }

  const postedBills: ParsedPostedBill[] = []
  for (const move of input.accountMoves) {
    const moveId = idStr(move.id)
    if (!moveId || !poInvoiceIds.has(moveId)) continue
    if (enumTagLower(move.moveType ?? move.move_type) !== "ininvoice") continue
    if (enumTagLower(move.state) !== "posted") continue
    const movePartnerId = idStr(move.partnerId ?? move.partner_id)
    if (partnerId && movePartnerId && movePartnerId !== partnerId) continue

    const parsed = parsePostedBill(move, linesByMoveId.get(moveId) ?? [], currencyById)
    if (!parsed.ok) {
      return { status: "blocked", reasonCode: parsed.code, message: parsed.message }
    }
    postedBills.push(parsed.bill)
  }

  const billById = new Map<string, ParsedPostedBill>()
  const billLineById = new Map<string, { bill: ParsedPostedBill; line: ParsedBillLine }>()
  for (const bill of postedBills) {
    billById.set(bill.billId, bill)
    for (const line of bill.expenseLines) {
      billLineById.set(line.billLineId, { bill, line })
    }
  }

  const poLines = input.purchaseOrderLines.filter(
    (line) => idStr(line.orderId ?? line.order_id) === purchaseOrderId,
  )
  const poLineById = new Map<string, PurchaseOrderLineSummaryRow>()
  for (const line of poLines) {
    const lineId = idStr(line.id)
    if (lineId) poLineById.set(lineId, line)
  }

  const requestedSourceBillId = idStr(input.sourceBillId)
  const resolvedBillIds = new Set<string>()
  const resolvedPairs: Array<{
    returnLine: PurchaseReturnLineRow
    returnLineId: string
    poLineId: string | null
    productId: string
    returnQty: number
    bill: ParsedPostedBill
    billLine: ParsedBillLine
  }> = []

  for (const returnLine of refundLines) {
    const returnLineId = idStr(returnLine.id) ?? "0"
    const poLineId = idStr(returnLine.purchaseOrderLineId ?? returnLine.purchase_order_line_id)
    const productId = idStr(returnLine.productId ?? returnLine.product_id)
    const uomId = idStr(returnLine.productUom ?? returnLine.product_uom)
    const returnQty = Number(returnLine.productUomQty ?? returnLine.product_uom_qty ?? 0)
    const returnPrice = Number(returnLine.priceUnit ?? returnLine.price_unit ?? 0)

    if (!productId || !Number.isFinite(returnQty) || returnQty <= 0) {
      return {
        status: "blocked",
        reasonCode: "invalid_numeric_evidence",
        message: `Manual review required: purchase return line #${returnLineId} has invalid product or quantity.`,
      }
    }

    let candidates: Array<{ bill: ParsedPostedBill; line: ParsedBillLine }> = []
    let requireExactPrice = false

    if (poLineId) {
      const poLine = poLineById.get(poLineId)
      if (!poLine) {
        return {
          status: "blocked",
          reasonCode: "missing_bill_line_provenance",
          message: `Manual review required: purchase order line #${poLineId} not found on source PO.`,
        }
      }
      const invoiceLineIds = (poLine.invoiceLines ?? poLine.invoice_lines ?? [])
        .map((id) => idStr(id))
        .filter((id): id is string => id !== null)
      candidates = invoiceLineIds
        .map((id) => billLineById.get(id))
        .filter((entry): entry is { bill: ParsedPostedBill; line: ParsedBillLine } => entry !== undefined)
        .filter((entry) => (requestedSourceBillId ? entry.bill.billId === requestedSourceBillId : true))
    } else {
      requireExactPrice = true
      const matchingPoLines = poLines.filter((pol) => {
        const polProduct = idStr(pol.productId ?? pol.product_id)
        const polUom = idStr(pol.productUom ?? pol.product_uom)
        const polPrice = Number(pol.priceUnit ?? pol.price_unit ?? NaN)
        return (
          polProduct === productId &&
          polUom === uomId &&
          Math.abs(polPrice - returnPrice) <= PRICE_EPSILON
        )
      })
      if (matchingPoLines.length === 0) {
        return {
          status: "blocked",
          reasonCode: "no_posted_bill",
          message: `Manual review required: no posted vendor bill line matches legacy return line #${returnLineId}.`,
        }
      }
      if (matchingPoLines.length > 1) {
        return {
          status: "blocked",
          reasonCode: "ambiguous_bill_line_linkage",
          message: `Manual review required: legacy return line #${returnLineId} matches multiple PO lines with no deterministic line link.`,
        }
      }
      const invoiceLineIds = (matchingPoLines[0].invoiceLines ?? matchingPoLines[0].invoice_lines ?? [])
        .map((id) => idStr(id))
        .filter((id): id is string => id !== null)
      candidates = invoiceLineIds
        .map((id) => billLineById.get(id))
        .filter((entry): entry is { bill: ParsedPostedBill; line: ParsedBillLine } => entry !== undefined)
        .filter((entry) => (requestedSourceBillId ? entry.bill.billId === requestedSourceBillId : true))
    }

    if (candidates.length === 0) {
      const hasUnlinkedPostedProductLine = Array.from(billLineById.values()).some(
        (entry) =>
          (requestedSourceBillId ? entry.bill.billId === requestedSourceBillId : true) &&
          entry.line.productId === productId,
      )
      if (hasUnlinkedPostedProductLine) {
        return {
          status: "blocked",
          reasonCode: "missing_bill_line_provenance",
          message: `Manual review required: return line #${returnLineId} lacks canonical bill-line provenance to posted vendor bills.`,
        }
      }
      return {
        status: "blocked",
        reasonCode: "no_posted_bill",
        message: `Manual review required: no posted vendor bill is linked to return line #${returnLineId}. Post the vendor bill first.`,
      }
    }

    if (candidates.length > 1) {
      const distinctBills = new Map<string, string>()
      for (const entry of candidates) {
        distinctBills.set(entry.bill.billId, entry.bill.billName)
      }
      const candidateBills: CandidateBillOption[] = Array.from(distinctBills.entries()).map(
        ([billId, billName]) => ({ billId, billName }),
      )
      return {
        status: "blocked",
        reasonCode: "ambiguous_bill_line_linkage",
        message: `Manual review required: return line #${returnLineId} matches multiple posted bill lines (${candidates
          .map((c) => `#${c.line.billLineId}`)
          .join(", ")}).`,
        candidateBills: candidateBills.length > 1 ? candidateBills : undefined,
      }
    }

    const { bill, line: billLine } = candidates[0]
    if (billLine.productId !== productId) {
      return {
        status: "blocked",
        reasonCode: "bill_line_economics_mismatch",
        message: `Manual review required: return line #${returnLineId} product disagrees with posted bill line #${billLine.billLineId}.`,
      }
    }
    if (billLine.productUomId && uomId && billLine.productUomId !== uomId) {
      return {
        status: "blocked",
        reasonCode: "bill_line_economics_mismatch",
        message: `Manual review required: return line #${returnLineId} unit of measure disagrees with posted bill line #${billLine.billLineId}.`,
      }
    }
    if (requireExactPrice && Math.abs(billLine.priceUnit - returnPrice) > PRICE_EPSILON) {
      return {
        status: "blocked",
        reasonCode: "bill_line_economics_mismatch",
        message: `Manual review required: legacy return line #${returnLineId} price disagrees with posted bill line #${billLine.billLineId}.`,
      }
    }

    resolvedBillIds.add(bill.billId)
    resolvedPairs.push({
      returnLine,
      returnLineId,
      poLineId,
      productId,
      returnQty,
      bill,
      billLine,
    })
  }

  if (resolvedBillIds.size !== 1) {
    return {
      status: "blocked",
      reasonCode: "multiple_source_bills",
      message: `Manual review required: return spans multiple posted vendor bills (${Array.from(resolvedBillIds).join(", ")}).`,
    }
  }

  const sourceBillId = Array.from(resolvedBillIds)[0]
  const sourceBill = billById.get(sourceBillId)
  if (!sourceBill) {
    return {
      status: "blocked",
      reasonCode: "no_posted_bill",
      message: "Manual review required: resolved posted vendor bill is unavailable.",
    }
  }

  const priorCredits = loadPriorCredits(
    purchaseOrderId,
    new Set(postedBills.map((b) => b.billId)),
    input.purchaseReturns,
    input.accountMoves,
  )
  const ambiguousCreditId = priorCredits.ambiguousBills.get(sourceBillId)
  if (ambiguousCreditId) {
    return {
      status: "blocked",
      reasonCode: "ambiguous_prior_vendor_credit",
      message: `Manual review required: posted bill ${sourceBill.billName} has an unattributed vendor credit #${ambiguousCreditId}.`,
    }
  }

  const runningPrior = new Map<string, PriorLineUsage>()
  for (const [k, v] of priorCredits.byBillLine.entries()) {
    runningPrior.set(k, {
      quantity: v.quantity,
      subtotalDocMinor: v.subtotalDocMinor,
      taxDocMinorByTaxId: new Map(v.taxDocMinorByTaxId),
    })
  }

  const expenseLines: PreviewCreditExpenseLine[] = []
  const taxBuckets = new Map<
    string,
    {
      taxId: string
      taxGroupId: string | null
      taxAccountId: string
      name: string
      amountDocMinor: number
      baseDocMinor: number
    }
  >()

  for (const item of resolvedPairs) {
    const prior = runningPrior.get(item.billLine.billLineId) ?? {
      quantity: 0,
      subtotalDocMinor: 0,
      taxDocMinorByTaxId: new Map<string, number>(),
    }
    const remainingQty = item.billLine.quantity - prior.quantity
    if (item.returnQty > remainingQty + QTY_EPSILON) {
      return {
        status: "blocked",
        reasonCode: "return_quantity_exceeds_remaining",
        message: `Return line #${item.returnLineId} quantity (${item.returnQty}) exceeds remaining creditable quantity (${Math.max(0, remainingQty)}) on bill line #${item.billLine.billLineId}.`,
      }
    }

    const netAlloc = proportionalMinor(
      item.billLine.subtotalDocMinor,
      prior.subtotalDocMinor,
      item.billLine.quantity,
      prior.quantity,
      item.returnQty,
    )
    if (!netAlloc) {
      return {
        status: "blocked",
        reasonCode: "return_amount_exceeds_remaining",
        message: `Return line #${item.returnLineId} exceeds remaining creditable amount on bill line #${item.billLine.billLineId}.`,
      }
    }

    let lineTaxMinorSum = 0
    const appliedTaxes: Array<{ taxId: string; amountDocMinor: number }> = []

    for (const split of item.billLine.taxSplits) {
      const priorTaxMinor = prior.taxDocMinorByTaxId.get(split.taxId) ?? 0
      const taxAlloc = proportionalMinor(
        split.taxAmountDocMinor,
        priorTaxMinor,
        item.billLine.quantity,
        prior.quantity,
        item.returnQty,
      )
      if (!taxAlloc) {
        return {
          status: "blocked",
          reasonCode: "return_amount_exceeds_remaining",
          message: `Return line #${item.returnLineId} exceeds remaining creditable tax for tax #${split.taxId}.`,
        }
      }
      lineTaxMinorSum += taxAlloc.creditMinor
      appliedTaxes.push({ taxId: split.taxId, amountDocMinor: taxAlloc.creditMinor })

      const bucketKey = `${split.taxId}:${split.taxAccountId}`
      const existingBucket = taxBuckets.get(bucketKey) ?? {
        taxId: split.taxId,
        taxGroupId: split.taxGroupId,
        taxAccountId: split.taxAccountId,
        name: split.name,
        amountDocMinor: 0,
        baseDocMinor: 0,
      }
      existingBucket.amountDocMinor += taxAlloc.creditMinor
      existingBucket.baseDocMinor += netAlloc.creditMinor
      taxBuckets.set(bucketKey, existingBucket)
    }

    const nextPrior: PriorLineUsage = {
      quantity: prior.quantity + item.returnQty,
      subtotalDocMinor: prior.subtotalDocMinor + netAlloc.creditMinor,
      taxDocMinorByTaxId: new Map(prior.taxDocMinorByTaxId),
    }
    for (const applied of appliedTaxes) {
      nextPrior.taxDocMinorByTaxId.set(
        applied.taxId,
        (nextPrior.taxDocMinorByTaxId.get(applied.taxId) ?? 0) + applied.amountDocMinor,
      )
    }
    runningPrior.set(item.billLine.billLineId, nextPrior)

    expenseLines.push({
      purchaseReturnLineId: item.returnLineId,
      purchaseOrderLineId: item.poLineId,
      sourceBillLineId: item.billLine.billLineId,
      productId: item.productId,
      expenseAccountId: item.billLine.expenseAccountId,
      billedQuantity: item.billLine.quantity,
      priorCreditedQuantity: prior.quantity,
      returnQuantity: item.returnQty,
      priceUnit: item.billLine.priceUnit,
      subtotalDocMinor: netAlloc.creditMinor,
      subtotalDoc: minorToMajor(netAlloc.creditMinor, sourceBill.currencyDecimals),
      taxDocMinor: lineTaxMinorSum,
      taxDoc: minorToMajor(lineTaxMinorSum, sourceBill.currencyDecimals),
      totalDoc: minorToMajor(netAlloc.creditMinor + lineTaxMinorSum, sourceBill.currencyDecimals),
      isFinalReturn: netAlloc.isFinal,
    })
  }

  const taxLines: PreviewCreditTaxLine[] = Array.from(taxBuckets.values())
    .filter((bucket) => bucket.amountDocMinor > 0)
    .map((bucket) => ({
      taxId: bucket.taxId,
      taxGroupId: bucket.taxGroupId,
      taxAccountId: bucket.taxAccountId,
      name: bucket.name,
      amountDocMinor: bucket.amountDocMinor,
      amountDoc: minorToMajor(bucket.amountDocMinor, sourceBill.currencyDecimals),
      baseDoc: minorToMajor(bucket.baseDocMinor, sourceBill.currencyDecimals),
    }))

  const amountUntaxedDocMinor = expenseLines.reduce((acc, line) => acc + line.subtotalDocMinor, 0)
  const amountTaxDocMinor = taxLines.reduce((acc, line) => acc + line.amountDocMinor, 0)
  const amountTotalDocMinor = amountUntaxedDocMinor + amountTaxDocMinor

  if (amountTotalDocMinor <= 0) {
    return {
      status: "blocked",
      reasonCode: "invalid_numeric_evidence",
      message: "Computed vendor credit total must be greater than zero.",
    }
  }

  return {
    status: "ready",
    plan: {
      sourceBillId: sourceBill.billId,
      sourceBillName: sourceBill.billName,
      journalId: sourceBill.journalId,
      currencyId: sourceBill.currencyId,
      currencyCode: sourceBill.currencyCode,
      currencyDecimals: sourceBill.currencyDecimals,
      payableAccountId: sourceBill.payableAccountId,
      expenseLines,
      taxLines,
      amountUntaxedDocMinor,
      amountTaxDocMinor,
      amountTotalDocMinor,
      amountUntaxedDoc: minorToMajor(amountUntaxedDocMinor, sourceBill.currencyDecimals),
      amountTaxDoc: minorToMajor(amountTaxDocMinor, sourceBill.currencyDecimals),
      amountTotalDoc: minorToMajor(amountTotalDocMinor, sourceBill.currencyDecimals),
    },
  }
}
