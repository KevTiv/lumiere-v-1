import type {
  PlanFlowKind,
  PlanRecordLink,
  PlanScopedCandidate,
  PlanStepCardItem,
  ReviewedPlanCardData,
} from "@/components/ai-chat/plans/reviewed-plan-view-model"
import type {
  DocumentTriageAnalysis,
  DocumentTriagePlanInput,
  DocumentTriageTarget,
  DocumentTriageWarningDetail,
  DocumentTriageWarnings,
  ScopedCandidateDto,
} from "@lumiere/query-hooks/hooks/document-triage"
import type {
  ReviewedPlanDto,
  ReviewedPlanFlowKind,
  ReviewedPlanStepDto,
} from "@lumiere/query-hooks/hooks/reviewed-plans"

export interface VendorBillLineDraft {
  id: string
  description: string
  expenseAccountId: string
  quantity: string
  unitPrice: string
  discount: string
  taxId: string
}

export interface VendorBillDraft {
  partnerId: string
  journalId: string
  payableAccountId: string
  currencyId: string
  invoiceDate: string
  dueDate: string
  reference: string
  lines: VendorBillLineDraft[]
}

export interface ExpenseDraft {
  employeeId: string
  description: string
  date: string
  currencyId: string
  unitAmount: string
  quantity: string
  categoryId: string
  expenseSheetId: string
  reference: string
}

export interface AttachExistingDraft {
  selectedCandidateId: string
  resModel: string
  resId: string
  note: string
}

export interface ReferenceOnlyDraft {
  note: string
}

export type TriageDraftByTarget = {
  vendor_bill: VendorBillDraft
  employee_expense: ExpenseDraft
  attach_existing: AttachExistingDraft
  reference_only: ReferenceOnlyDraft
}

export type TriageValidationErrors = Record<string, string>

export interface TriageGuardrailAlert {
  id: string
  title: string
  message: string
  severity: "warning" | "error" | "info"
  href?: string
}

export interface NormalizedCitation {
  pageNumber: number | null
  field?: string
  quote: string
}

/** Fields read from a document row. Rows arrive in either naming style. */
export interface TriageSourceDocument {
  id?: unknown
  name?: unknown
  fileName?: unknown
  file_name?: unknown
  mimetype?: unknown
  mimeType?: unknown
  fileSize?: unknown
  file_size?: unknown
  resModel?: unknown
  res_model?: unknown
  isDeleted?: unknown
  is_deleted?: unknown
}

export interface UnlinkedDocumentSummary {
  id: number
  name: string
  fileName: string
  mimetype: string
  fileSize: number | null
  raw: TriageSourceDocument
}

const KNOWN_CARD_FLOWS: ReadonlySet<PlanFlowKind> = new Set<PlanFlowKind>([
  "cash_review",
  "quote_to_payment",
  "purchasing",
  "stock_exception",
  "expense_review",
])

export const FLOW_BADGE_LABELS: Record<ReviewedPlanFlowKind, string> = {
  cash_review: "Cash Review",
  quote_to_payment: "Quote to Payment",
  purchasing: "Purchasing",
  stock_exception: "Stock Exception",
  expense_review: "Expense Review",
  document_triage: "Document Triage",
}

export function formatFlowBadgeLabel(flow: string): string {
  if (flow in FLOW_BADGE_LABELS) {
    return FLOW_BADGE_LABELS[flow as ReviewedPlanFlowKind]
  }
  return flow.replaceAll("_", " ")
}

export function formatMinorCurrency(amountMinor: number, currency: string): string {
  const major = amountMinor / 100
  return `${major.toFixed(2)} ${currency}`
}

export function resolvePredictedTarget(
  analysis: DocumentTriageAnalysis,
): DocumentTriageTarget {
  const raw =
    analysis.proposal.recommendedTarget ?? analysis.proposal.predictedTarget ?? ""
  switch (raw) {
    case "vendor_bill":
      return "vendor_bill"
    case "employee_expense":
      return "employee_expense"
    case "attach_existing":
      return "attach_existing"
    case "reference_only":
    case "keep_reference":
      return "reference_only"
    default:
      return "reference_only"
  }
}

export function resolveProposalSummary(analysis: DocumentTriageAnalysis): {
  predictedTarget: DocumentTriageTarget
  rationale: string | null
  ambiguityNote: string | null
  citations: NormalizedCitation[]
  extractedText: string | null
} {
  const predictedTarget = resolvePredictedTarget(analysis)
  const matchingCandidate = analysis.proposal.candidates?.find(
    (c) => c.targetKey === predictedTarget,
  ) ?? analysis.proposal.candidates?.[0]

  const rationale =
    analysis.proposal.rationale?.trim() ||
    matchingCandidate?.rationale?.trim() ||
    null
  const ambiguityNote =
    analysis.proposal.ambiguityNote?.trim() ||
    matchingCandidate?.ambiguityNote?.trim() ||
    null

  const citations: NormalizedCitation[] = []
  const seen = new Set<string>()
  const pushCitation = (pageNumber: number | null, quote: string, field?: string) => {
    const trimmed = quote.trim()
    if (!trimmed) return
    const key = `${pageNumber ?? ""}:${field ?? ""}:${trimmed}`
    if (seen.has(key)) return
    seen.add(key)
    citations.push({ pageNumber, quote: trimmed, field })
  }

  for (const item of analysis.proposal.citations ?? []) {
    const pageNumber =
      typeof item.page === "number"
        ? item.page
        : typeof item.pageIndex === "number"
          ? item.pageIndex + 1
          : null
    pushCitation(pageNumber, item.excerpt ?? item.quote ?? "", item.field ?? undefined)
  }

  for (const cand of analysis.proposal.candidates ?? []) {
    for (const cite of cand.citations ?? []) {
      pushCitation(cite.pageIndex + 1, cite.quote, cand.targetKey)
    }
  }

  const vbCitations = analysis.proposal.extracted?.vendorBill?.citations ?? {}
  for (const [field, cite] of Object.entries(vbCitations)) {
    pushCitation(cite.pageIndex + 1, cite.quote, field)
  }

  const expCitations = analysis.proposal.extracted?.employeeExpense?.citations ?? {}
  for (const [field, cite] of Object.entries(expCitations)) {
    pushCitation(cite.pageIndex + 1, cite.quote, field)
  }

  const extractedText =
    analysis.extractedText?.trim() ||
    analysis.proposal.extractedText?.trim() ||
    null

  return {
    predictedTarget,
    rationale,
    ambiguityNote,
    citations,
    extractedText,
  }
}

function resolveCardFlowKind(plan: ReviewedPlanDto): PlanFlowKind {
  if (KNOWN_CARD_FLOWS.has(plan.flow as PlanFlowKind)) {
    return plan.flow as PlanFlowKind
  }
  const hasExpenseStep = plan.steps.some(
    (step) =>
      step.nativeCommand?.includes("expense") ||
      step.estimate.requiredPermissions.some((perm) =>
        perm.resource.includes("expense"),
      ),
  )
  return hasExpenseStep ? "expense_review" : "purchasing"
}

function formatMonetaryLabel(step: ReviewedPlanStepDto): string | undefined {
  const impact = step.estimate.monetaryImpact
  if (!impact) return undefined
  const sign =
    impact.direction === "credit"
      ? "+"
      : impact.direction === "debit" || impact.direction === "charge"
        ? "-"
        : ""
  return `${sign}${formatMinorCurrency(impact.amountMinor, impact.currency)}`
}

function formatStockLabel(step: ReviewedPlanStepDto): string | undefined {
  const impact = step.estimate.stockImpact
  if (!impact) return undefined
  const sign = impact.quantityDelta > 0 ? "+" : ""
  return `${sign}${impact.quantityDelta} ${impact.unit} (WH #${impact.warehouseId})`
}

function computeBudgetWarning(step: ReviewedPlanStepDto): {
  budgetWarning?: string
  overBudget: boolean
} {
  const budget = step.estimate.budgetConstraint
  if (!budget) return { overBudget: false }
  const additional = step.estimate.monetaryImpact?.amountMinor ?? 0
  const projected = budget.committedMinor + additional
  if (projected <= budget.limitMinor) {
    return { overBudget: false }
  }
  const roleSuffix = budget.escalationRole
    ? ` (${budget.escalationRole} escalation required)`
    : " (escalation required)"
  return {
    overBudget: true,
    budgetWarning: `Exceeds ${budget.budgetKey} limit: ${formatMinorCurrency(projected, budget.currency)} / ${formatMinorCurrency(budget.limitMinor, budget.currency)}${roleSuffix}`,
  }
}

function dedupeRecordLinks(step: ReviewedPlanStepDto): PlanRecordLink[] {
  const combined = [
    ...(step.recordLinks ?? []),
    ...(step.receipt?.recordLinks ?? []),
  ]
  const seen = new Set<string>()
  const out: PlanRecordLink[] = []
  for (const link of combined) {
    const key = `${link.module}:${link.entityType}:${link.recordId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      module: link.module,
      entityType: link.entityType,
      recordId: link.recordId,
      companyId: link.companyId,
      label: link.label,
      href: link.href,
    })
  }
  return out
}

function mapStepToCardItem(step: ReviewedPlanStepDto): PlanStepCardItem {
  const { budgetWarning, overBudget } = computeBudgetWarning(step)
  const candidates: PlanScopedCandidate[] = (
    step.disambiguation?.candidates ?? []
  ).map((candidate) => ({
    candidateId: candidate.candidateId,
    organizationId: candidate.organizationId,
    companyId: candidate.companyId,
    entityType: candidate.entityType,
    recordId: candidate.recordId,
    label: candidate.label,
    ...(candidate.reference ? { reference: candidate.reference } : {}),
    ...(candidate.subtitle ? { subtitle: candidate.subtitle } : {}),
  }))

  return {
    stepId: step.stepId,
    stepIndex: step.stepIndex,
    title: step.title,
    description: step.description,
    kind: step.kind,
    status: step.status,
    affectedRecordCount: step.estimate.affectedRecordCount,
    monetaryLabel: formatMonetaryLabel(step),
    stockLabel: formatStockLabel(step),
    requiredPermissions: (step.estimate.requiredPermissions ?? []).map(
      (perm) => `${perm.resource}:${perm.action}`,
    ),
    budgetWarning,
    invalidationReason: step.invalidationReason ?? undefined,
    blockReason: step.blockReason ?? undefined,
    disambiguationPrompt: step.disambiguation?.prompt ?? undefined,
    candidates,
    selectedCandidateId: step.disambiguation?.selectedCandidateId ?? undefined,
    requiresEscalationApprover: overBudget,
    recordLinks: dedupeRecordLinks(step),
  }
}

/**
 * Maps a backend ReviewedPlanDto into the ReviewedPlanCardData shape consumed
 * by ReviewedPlanCard / deriveReviewedPlanViewModel, handling `document_triage`
 * safely without modifying the shared UI card component.
 */
export function mapReviewedPlanToCardData(
  plan: ReviewedPlanDto,
): ReviewedPlanCardData {
  return {
    planId: plan.planId,
    flow: resolveCardFlowKind(plan),
    title: plan.title,
    summary: plan.summary,
    status: plan.status,
    currentStepIndex: plan.currentStepIndex,
    checkpointSequence: plan.lineage?.sequence ?? 0,
    cancellationReason: plan.cancellation?.reason ?? undefined,
    steps: plan.steps.map(mapStepToCardItem),
  }
}

/**
 * Selects the highest-ranked grounded candidate (descending `score`, preserving
 * server order on ties). Returns `null` when the candidate list is empty so
 * callers never fabricate IDs.
 */
export function pickTopCandidate(
  candidates: readonly ScopedCandidateDto[] | undefined | null,
): ScopedCandidateDto | null {
  if (!candidates || candidates.length === 0) return null
  let best = candidates[0]
  let bestScore =
    typeof best.score === "number" && Number.isFinite(best.score)
      ? best.score
      : -Infinity
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]
    const score =
      typeof candidate.score === "number" && Number.isFinite(candidate.score)
        ? candidate.score
        : -Infinity
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

function matchCandidateByHint(
  candidates: readonly ScopedCandidateDto[] | undefined | null,
  hint: string | null | undefined,
): ScopedCandidateDto | null {
  if (!candidates || candidates.length === 0) return null
  const normalized = hint?.trim().toLowerCase()
  if (normalized) {
    const exact = candidates.find(
      (candidate) =>
        candidate.reference?.trim().toLowerCase() === normalized ||
        candidate.label.trim().toLowerCase() === normalized,
    )
    if (exact) return exact
    const partial = candidates.find(
      (candidate) =>
        candidate.label.toLowerCase().includes(normalized) ||
        (candidate.reference?.toLowerCase().includes(normalized) ?? false) ||
        (candidate.subtitle?.toLowerCase().includes(normalized) ?? false),
    )
    if (partial) return partial
  }
  return pickTopCandidate(candidates)
}

function toIdString(candidate: ScopedCandidateDto | null): string {
  if (
    !candidate ||
    !Number.isSafeInteger(candidate.recordId) ||
    candidate.recordId <= 0
  ) {
    return ""
  }
  return String(candidate.recordId)
}

function toNumericString(value: number | null | undefined, fallback = ""): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value)
  }
  return fallback
}

function normalizeIsoDate(raw: string | null | undefined): string {
  if (!raw) return ""
  const trimmed = raw.trim()
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed)
  return match ? match[1] : ""
}

export function buildInitialVendorBillDraft(
  analysis: DocumentTriageAnalysis,
): VendorBillDraft {
  const { grounding, proposal } = analysis
  const extracted = proposal.extracted ?? {}
  const vb = extracted.vendorBill ?? null

  const vendorName = vb?.vendorName ?? extracted.vendorName
  const currencyCode = vb?.currencyCode ?? extracted.currencyCode
  const invoiceDate = vb?.invoiceDate ?? extracted.invoiceDate
  const dueDate = vb?.dueDate ?? extracted.dueDate
  const invoiceNumber = vb?.invoiceNumber ?? extracted.invoiceNumber
  const reference = vb?.poReference ?? extracted.reference
  const subtotalAmount = vb?.subtotal ?? extracted.subtotalAmount
  const totalAmount = vb?.grandTotal ?? extracted.totalAmount
  const extractedLines = vb?.lines ?? extracted.lines ?? []

  const topVendor = matchCandidateByHint(grounding.vendors, vendorName)
  const topJournal = pickTopCandidate(grounding.journals)
  const topPayable = pickTopCandidate(grounding.payableAccounts)
  const topCurrency = matchCandidateByHint(grounding.currencies, currencyCode)
  const defaultExpenseAccount = pickTopCandidate(grounding.expenseAccounts)

  const lines: VendorBillLineDraft[] =
    extractedLines.length > 0
      ? extractedLines.map((line, index) => {
          const matchedAccount =
            matchCandidateByHint(grounding.expenseAccounts, line.accountHint) ??
            defaultExpenseAccount
          const taxRate = line.taxRateHint ?? line.taxRate
          const matchedTax = line.taxLabel
            ? matchCandidateByHint(grounding.taxes, line.taxLabel)
            : typeof taxRate === "number" && Number.isFinite(taxRate)
              ? matchCandidateByHint(grounding.taxes, `${taxRate}%`)
              : null
          const quantity =
            typeof line.quantity === "number" &&
            Number.isFinite(line.quantity) &&
            line.quantity > 0
              ? line.quantity
              : 1
          const lineTotalVal = line.lineTotal ?? line.subtotal
          const unitPrice =
            typeof line.unitPrice === "number" && Number.isFinite(line.unitPrice)
              ? line.unitPrice
              : typeof lineTotalVal === "number" && Number.isFinite(lineTotalVal)
                ? Number((lineTotalVal / quantity).toFixed(2))
                : null

          return {
            id: `line-${index + 1}`,
            description: line.description?.trim() ?? "",
            expenseAccountId: toIdString(matchedAccount),
            quantity: String(quantity),
            unitPrice: toNumericString(unitPrice),
            discount: toNumericString(line.discount, "0"),
            taxId: toIdString(matchedTax),
          }
        })
      : [
          {
            id: "line-1",
            description:
              invoiceNumber?.trim() ||
              reference?.trim() ||
              analysis.fileName?.trim() ||
              "",
            expenseAccountId: toIdString(defaultExpenseAccount),
            quantity: "1",
            unitPrice: toNumericString(subtotalAmount ?? totalAmount),
            discount: "0",
            taxId: "",
          },
        ]

  return {
    partnerId: toIdString(topVendor),
    journalId: toIdString(topJournal),
    payableAccountId: toIdString(topPayable),
    currencyId: toIdString(topCurrency),
    invoiceDate: normalizeIsoDate(invoiceDate),
    dueDate: normalizeIsoDate(dueDate),
    reference: invoiceNumber?.trim() || reference?.trim() || "",
    lines,
  }
}

export function buildInitialExpenseDraft(
  analysis: DocumentTriageAnalysis,
): ExpenseDraft {
  const { grounding, proposal } = analysis
  const extracted = proposal.extracted ?? {}
  const exp = extracted.employeeExpense ?? null
  const vb = extracted.vendorBill ?? null

  const employeeName = extracted.employeeName
  const currencyCode =
    exp?.currencyCode ?? vb?.currencyCode ?? extracted.currencyCode
  const categoryHint = exp?.categoryHint ?? extracted.expenseCategoryHint
  const description =
    exp?.description?.trim() ||
    exp?.merchantName?.trim() ||
    extracted.expenseDescription?.trim() ||
    extracted.reference?.trim() ||
    analysis.fileName?.trim() ||
    ""
  const date = exp?.date ?? extracted.expenseDate ?? vb?.invoiceDate ?? extracted.invoiceDate
  const amount =
    exp?.totalAmount ??
    extracted.totalAmount ??
    vb?.grandTotal ??
    extracted.subtotalAmount

  const topEmployee = matchCandidateByHint(grounding.employees, employeeName)
  const topCurrency = matchCandidateByHint(grounding.currencies, currencyCode)
  const topCategory = matchCandidateByHint(
    grounding.expenseCategories,
    categoryHint,
  )

  return {
    employeeId: toIdString(topEmployee),
    description,
    date: normalizeIsoDate(date),
    currencyId: toIdString(topCurrency),
    unitAmount: toNumericString(amount),
    quantity: "1",
    categoryId: toIdString(topCategory),
    expenseSheetId: "",
    reference:
      vb?.invoiceNumber?.trim() ||
      extracted.invoiceNumber?.trim() ||
      extracted.reference?.trim() ||
      "",
  }
}

export function buildInitialAttachExistingDraft(
  analysis: DocumentTriageAnalysis,
): AttachExistingDraft {
  const topRecord = pickTopCandidate(analysis.grounding.existingRecords)
  if (!topRecord) {
    return {
      selectedCandidateId: "",
      resModel: "",
      resId: "",
      note: "",
    }
  }
  return {
    selectedCandidateId: topRecord.candidateId,
    resModel: topRecord.entityType,
    resId: toIdString(topRecord),
    note: "",
  }
}

function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^[1-9]\d*$/.test(trimmed)) return null
  const value = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

export function computeVendorBillTotals(lines: readonly VendorBillLineDraft[]): {
  lineSubtotals: number[]
  subtotal: number
  total: number
} {
  const lineSubtotals = lines.map((line) => {
    const quantity = parseFiniteNumber(line.quantity) ?? 0
    const unitPrice = parseFiniteNumber(line.unitPrice) ?? 0
    const discount = parseFiniteNumber(line.discount) ?? 0
    const clampedDiscount = Math.min(100, Math.max(0, discount))
    const lineTotal = quantity * unitPrice * (1 - clampedDiscount / 100)
    return Number.isFinite(lineTotal) ? Math.round(lineTotal * 100) / 100 : 0
  })
  const subtotal =
    Math.round(lineSubtotals.reduce((sum, item) => sum + item, 0) * 100) / 100
  return {
    lineSubtotals,
    subtotal,
    total: subtotal,
  }
}

export function validateTriageDraft<T extends DocumentTriageTarget>(
  target: T,
  draft: TriageDraftByTarget[T],
): TriageValidationErrors {
  const errors: TriageValidationErrors = {}

  if (target === "vendor_bill") {
    const bill = draft as VendorBillDraft
    if (!parsePositiveInt(bill.partnerId)) {
      errors.partnerId = "Select a vendor before preparing the plan."
    }
    if (!parsePositiveInt(bill.journalId)) {
      errors.journalId = "Select a purchase journal."
    }
    if (!parsePositiveInt(bill.payableAccountId)) {
      errors.payableAccountId = "Select an accounts payable account."
    }
    if (!parsePositiveInt(bill.currencyId)) {
      errors.currencyId = "Select a currency."
    }
    if (!normalizeIsoDate(bill.invoiceDate)) {
      errors.invoiceDate = "Enter a valid bill date (YYYY-MM-DD)."
    }
    if (bill.dueDate.trim() && !normalizeIsoDate(bill.dueDate)) {
      errors.dueDate = "Enter a valid due date (YYYY-MM-DD)."
    }

    if (!bill.lines || bill.lines.length === 0) {
      errors.lines = "Add at least one bill line item."
    } else {
      let billTotal = 0
      bill.lines.forEach((line, index) => {
        if (!line.description.trim()) {
          errors[`lines.${index}.description`] = "Line description is required."
        }
        if (!parsePositiveInt(line.expenseAccountId)) {
          errors[`lines.${index}.expenseAccountId`] =
            "Select an expense account for this line."
        }
        const qty = parseFiniteNumber(line.quantity)
        if (qty === null || qty <= 0) {
          errors[`lines.${index}.quantity`] = "Quantity must be greater than 0."
        }
        const unitPrice = parseFiniteNumber(line.unitPrice)
        if (unitPrice === null || unitPrice <= 0) {
          errors[`lines.${index}.unitPrice`] = "Unit price must be greater than 0."
        }
        const discount = parseFiniteNumber(line.discount || "0")
        if (discount === null || discount < 0 || discount >= 100) {
          errors[`lines.${index}.discount`] =
            "Discount must be between 0% and less than 100%."
        }
        if (
          qty !== null &&
          qty > 0 &&
          unitPrice !== null &&
          unitPrice > 0 &&
          discount !== null &&
          discount >= 0 &&
          discount < 100
        ) {
          const lineTotal = qty * unitPrice * (1 - discount / 100)
          if (lineTotal <= 0) {
            errors[`lines.${index}.total`] = "Line total must be greater than 0."
          } else {
            billTotal += lineTotal
          }
        }
      })
      if (billTotal <= 0 && !errors.lines) {
        errors.lines = "Bill lines must have a positive total amount."
      }
    }
    return errors
  }

  if (target === "employee_expense") {
    const expense = draft as ExpenseDraft
    if (!parsePositiveInt(expense.employeeId)) {
      errors.employeeId = "Select an employee."
    }
    if (!parsePositiveInt(expense.currencyId)) {
      errors.currencyId = "Select a currency."
    }
    if (!expense.description.trim()) {
      errors.description = "Enter an expense description."
    }
    if (!normalizeIsoDate(expense.date)) {
      errors.date = "Enter a valid expense date (YYYY-MM-DD)."
    }
    const unitAmount = parseFiniteNumber(expense.unitAmount)
    if (unitAmount === null || unitAmount <= 0) {
      errors.unitAmount = "Amount must be greater than 0."
    }
    const quantity = parseFiniteNumber(expense.quantity)
    if (quantity === null || quantity <= 0) {
      errors.quantity = "Quantity must be greater than 0."
    }
    return errors
  }

  if (target === "attach_existing") {
    const attach = draft as AttachExistingDraft
    if (!attach.resModel.trim()) {
      errors.resModel = "Select the target record type."
    }
    if (!parsePositiveInt(attach.resId)) {
      errors.resId = "Select an existing record to link this document to."
    }
    return errors
  }

  return errors
}

export function buildDocumentTriagePlanInput(args: {
  companyId: number
  documentId: number
  target: DocumentTriageTarget
  vendorBill: VendorBillDraft
  expense: ExpenseDraft
  attachExisting: AttachExistingDraft
  referenceOnly: ReferenceOnlyDraft
}): DocumentTriagePlanInput {
  const { companyId, documentId, target } = args

  if (target === "vendor_bill") {
    const bill = args.vendorBill
    return {
      companyId,
      documentId,
      target: "vendor_bill",
      vendorBill: {
        partnerId: Number.parseInt(bill.partnerId, 10),
        journalId: Number.parseInt(bill.journalId, 10),
        payableAccountId: Number.parseInt(bill.payableAccountId, 10),
        currencyId: Number.parseInt(bill.currencyId, 10),
        invoiceDate: bill.invoiceDate.trim(),
        dueDate: bill.dueDate.trim() || null,
        reference: bill.reference.trim() || null,
        lines: bill.lines.map((line) => {
          const parsedTaxId = parsePositiveInt(line.taxId)
          return {
            description: line.description.trim(),
            expenseAccountId: Number.parseInt(line.expenseAccountId, 10),
            quantity: Number(line.quantity),
            unitPrice: Number(line.unitPrice),
            discount: Number(line.discount || "0"),
            taxIds: parsedTaxId ? [parsedTaxId] : [],
          }
        }),
      },
    }
  }

  if (target === "employee_expense") {
    const expense = args.expense
    const categoryId = parsePositiveInt(expense.categoryId)
    const expenseSheetId = parsePositiveInt(expense.expenseSheetId)
    return {
      companyId,
      documentId,
      target: "employee_expense",
      expense: {
        employeeId: Number.parseInt(expense.employeeId, 10),
        description: expense.description.trim(),
        date: expense.date.trim(),
        currencyId: Number.parseInt(expense.currencyId, 10),
        unitAmount: Number(expense.unitAmount),
        quantity: Number(expense.quantity),
        categoryId: categoryId ?? null,
        expenseSheetId: expenseSheetId ?? null,
        reference: expense.reference.trim() || null,
      },
    }
  }

  if (target === "attach_existing") {
    return {
      companyId,
      documentId,
      target: "attach_existing",
      attachExisting: {
        resModel: args.attachExisting.resModel.trim(),
        resId: Number.parseInt(args.attachExisting.resId, 10),
        note: args.attachExisting.note.trim() || null,
      },
    }
  }

  return {
    companyId,
    documentId,
    target: "reference_only",
    referenceOnly: {
      note: args.referenceOnly.note.trim() || null,
    },
  }
}

function normalizeWarning(
  id: string,
  title: string,
  value: DocumentTriageWarningDetail | string | boolean | null | undefined,
  defaultSeverity: "warning" | "error" | "info",
  defaultBooleanMessage?: string,
): TriageGuardrailAlert | null {
  if (!value) return null
  if (typeof value === "boolean") {
    return {
      id,
      title,
      message: defaultBooleanMessage ?? title,
      severity: defaultSeverity,
    }
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return null
    return { id, title, message: trimmed, severity: defaultSeverity }
  }
  if (!value.message?.trim()) return null
  return {
    id: value.code || id,
    title,
    message: value.message.trim(),
    severity: value.severity ?? defaultSeverity,
    href: value.existingRecordHref ?? undefined,
  }
}

export function collectTriageGuardrailAlerts(
  warnings: DocumentTriageWarnings | undefined | null,
  proposalMultiDocWarning?: boolean,
): TriageGuardrailAlert[] {
  const multiDocValue =
    warnings?.multiDocumentPdf ?? (proposalMultiDocWarning ? true : null)
  if (!warnings && !multiDocValue) return []
  const items: Array<TriageGuardrailAlert | null> = [
    normalizeWarning(
      "duplicate_file_checksum",
      "Duplicate file checksum",
      warnings?.duplicateFileChecksum,
      "warning",
    ),
    normalizeWarning(
      "duplicate_business_record",
      "Possible duplicate business record",
      warnings?.duplicateBusinessRecord,
      "warning",
    ),
    normalizeWarning(
      "arithmetic_mismatch",
      "Arithmetic mismatch detected",
      warnings?.arithmeticMismatch,
      "warning",
    ),
    normalizeWarning(
      "closed_period",
      "Closed accounting period",
      warnings?.closedPeriod,
      "error",
    ),
    normalizeWarning(
      "multi_document_pdf",
      "Multi-document PDF detected",
      multiDocValue,
      "info",
      "This PDF appears to contain multiple documents. Review extracted totals carefully before creating a single entry.",
    ),
  ]

  const result = items.filter((item): item is TriageGuardrailAlert => item !== null)
  if (Array.isArray(warnings?.additional)) {
    warnings.additional.forEach((detail, index) => {
      const normalized = normalizeWarning(
        detail.code || `additional_${index}`,
        "Triage warning",
        detail,
        "warning",
      )
      if (normalized) result.push(normalized)
    })
  }
  return result
}

function parseDocumentId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw
  if (
    typeof raw === "bigint" &&
    raw > 0n &&
    raw <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(raw)
  }
  if (typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function isTruthyDeleted(doc: TriageSourceDocument): boolean {
  return doc.isDeleted === true || doc.is_deleted === true
}

function hasLinkedResModel(doc: TriageSourceDocument): boolean {
  const resModel = doc.resModel ?? doc.res_model
  return typeof resModel === "string" && resModel.trim().length > 0
}

export function filterUnlinkedDocuments(
  documents: readonly TriageSourceDocument[],
): UnlinkedDocumentSummary[] {
  const out: UnlinkedDocumentSummary[] = []
  for (const doc of documents) {
    if (isTruthyDeleted(doc) || hasLinkedResModel(doc)) continue
    const id = parseDocumentId(doc.id)
    if (id === null) continue
    const name =
      typeof doc.name === "string" && doc.name.trim()
        ? doc.name.trim()
        : `Document #${id}`
    const fileName =
      typeof doc.fileName === "string" && doc.fileName.trim()
        ? doc.fileName.trim()
        : typeof doc.file_name === "string" && doc.file_name.trim()
          ? doc.file_name.trim()
          : name
    const mimetype =
      typeof doc.mimetype === "string" && doc.mimetype.trim()
        ? doc.mimetype.trim()
        : typeof doc.mimeType === "string" && doc.mimeType.trim()
          ? doc.mimeType.trim()
          : "application/octet-stream"
    const rawSize = doc.fileSize ?? doc.file_size
    const fileSize =
      typeof rawSize === "number" && Number.isFinite(rawSize)
        ? rawSize
        : typeof rawSize === "bigint"
          ? Number(rawSize)
          : null
    out.push({ id, name, fileName, mimetype, fileSize, raw: doc })
  }
  return out
}

export function formatFileSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
