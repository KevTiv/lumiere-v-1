"use client"

import { useMemo, useState } from "react"
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  FileSearch,
  FileText,
  Plus,
  Trash2,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import {
  useAnalyzeDocumentTriage,
  useCreateDocumentTriagePlan,
  type DocumentTriageAnalysis,
  type DocumentTriageTarget,
  type ScopedCandidateDto,
} from "@lumiere/query-hooks/hooks/document-triage"
import type { ReviewedPlanDto } from "@lumiere/query-hooks/hooks/reviewed-plans"

import { ReviewedPlanPanel } from "../../../components/reviewed-plan-panel"
import {
  buildDocumentTriagePlanInput,
  buildInitialAttachExistingDraft,
  buildInitialExpenseDraft,
  buildInitialVendorBillDraft,
  collectTriageGuardrailAlerts,
  computeVendorBillTotals,
  filterUnlinkedDocuments,
  formatFileSize,
  resolveProposalSummary,
  validateTriageDraft,
  type AttachExistingDraft,
  type ExpenseDraft,
  type ReferenceOnlyDraft,
  type TriageValidationErrors,
  type VendorBillDraft,
} from "@/lib/document-triage-model"

export interface DocumentTriagePanelProps {
  organizationId: bigint
  companyId: number | null
  documents: Record<string, unknown>[]
  onOpenViewer?: (doc: Record<string, unknown>) => void
  onCompleted?: () => void
}

const TARGET_OPTIONS: ReadonlyArray<{
  value: DocumentTriageTarget
  label: string
  description: string
}> = [
  {
    value: "vendor_bill",
    label: "Vendor Bill",
    description: "Create a draft supplier bill in Accounting and link this file.",
  },
  {
    value: "employee_expense",
    label: "Employee Expense",
    description: "Record an employee expense claim and attach this receipt.",
  },
  {
    value: "attach_existing",
    label: "Attach to Existing Record",
    description: "Link this file to an existing order, bill, or record.",
  },
  {
    value: "reference_only",
    label: "Keep as Reference",
    description: "File this document as a reference without posting an entry.",
  },
]

const FALLBACK_RECORD_MODELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "account_move", label: "Invoice / Vendor Bill" },
  { value: "purchase_order", label: "Purchase Order" },
  { value: "sale_order", label: "Sale Order" },
  { value: "hr_expense", label: "Employee Expense" },
  { value: "expense_sheet", label: "Expense Sheet" },
  { value: "hr_employee", label: "Employee" },
  { value: "hr_contract", label: "HR Contract" },
  { value: "contact", label: "Contact / Partner" },
  { value: "product", label: "Product" },
  { value: "project_project", label: "Project" },
  { value: "project_task", label: "Project Task" },
  { value: "helpdesk_ticket", label: "Helpdesk Ticket" },
  { value: "mrp_production", label: "Manufacturing Order" },
  { value: "subscription", label: "Subscription" },
  { value: "proposal", label: "Proposal" },
  { value: "document_folder", label: "Document Folder" },
  { value: "hr_payslip", label: "Payslip" },
]

const SELECT_CLASSES =
  "h-(--control-height) w-full min-w-0 rounded-(--control-radius) border border-input bg-card px-2.5 py-(--control-padding-y) text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60"

const TEXTAREA_CLASSES =
  "w-full min-w-0 rounded-(--control-radius) border border-input bg-card px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60"

function candidateOptionLabel(candidate: ScopedCandidateDto): string {
  const parts = [candidate.label]
  if (candidate.reference) parts.push(`(${candidate.reference})`)
  if (candidate.subtitle) parts.push(`— ${candidate.subtitle}`)
  return parts.join(" ")
}

function targetLabel(target: DocumentTriageTarget): string {
  return TARGET_OPTIONS.find((item) => item.value === target)?.label ?? target
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {message}
    </p>
  )
}

export function DocumentTriagePanel({
  organizationId: _organizationId,
  companyId,
  documents,
  onOpenViewer,
  onCompleted,
}: DocumentTriagePanelProps) {
  const unlinkedDocs = useMemo(
    () => filterUnlinkedDocuments(documents),
    [documents],
  )

  const [selectedDocId, setSelectedDocId] = useState<number | null>(
    () => unlinkedDocs[0]?.id ?? null,
  )
  const [analysis, setAnalysis] = useState<DocumentTriageAnalysis | null>(null)
  const [target, setTarget] = useState<DocumentTriageTarget>("vendor_bill")
  const [vendorBill, setVendorBill] = useState<VendorBillDraft>({
    partnerId: "",
    journalId: "",
    payableAccountId: "",
    currencyId: "",
    invoiceDate: "",
    dueDate: "",
    reference: "",
    lines: [],
  })
  const [expense, setExpense] = useState<ExpenseDraft>({
    employeeId: "",
    description: "",
    date: "",
    currencyId: "",
    unitAmount: "",
    quantity: "1",
    categoryId: "",
    expenseSheetId: "",
    reference: "",
  })
  const [attachExisting, setAttachExisting] = useState<AttachExistingDraft>({
    selectedCandidateId: "",
    resModel: "",
    resId: "",
    note: "",
  })
  const [referenceOnly, setReferenceOnly] = useState<ReferenceOnlyDraft>({
    note: "",
  })
  const [errors, setErrors] = useState<TriageValidationErrors>({})
  const [ocrOpen, setOcrOpen] = useState(false)
  const [activePlan, setActivePlan] = useState<ReviewedPlanDto | null>(null)

  const analyzeMutation = useAnalyzeDocumentTriage()
  const planMutation = useCreateDocumentTriagePlan()

  const selectedDoc = useMemo(() => {
    if (selectedDocId !== null) {
      const found = unlinkedDocs.find((item) => item.id === selectedDocId)
      if (found) return found
    }
    return unlinkedDocs[0] ?? null
  }, [selectedDocId, unlinkedDocs])

  const validCompanyId =
    typeof companyId === "number" &&
    Number.isSafeInteger(companyId) &&
    companyId > 0
      ? companyId
      : null

  const proposalSummary = useMemo(
    () => (analysis ? resolveProposalSummary(analysis) : null),
    [analysis],
  )

  const guardrailAlerts = useMemo(
    () =>
      collectTriageGuardrailAlerts(
        analysis?.warnings,
        analysis?.proposal.multiDocumentWarning,
      ),
    [analysis],
  )

  const billTotals = useMemo(
    () => computeVendorBillTotals(vendorBill.lines),
    [vendorBill.lines],
  )

  const expenseTotal = useMemo(() => {
    const unit = Number(expense.unitAmount)
    const qty = Number(expense.quantity)
    if (!Number.isFinite(unit) || !Number.isFinite(qty) || unit <= 0 || qty <= 0) {
      return 0
    }
    return Math.round(unit * qty * 100) / 100
  }, [expense.unitAmount, expense.quantity])

  const selectedCurrencyCode = useMemo(() => {
    if (!analysis) return ""
    const activeCurrencyId =
      target === "vendor_bill" ? vendorBill.currencyId : expense.currencyId
    const match = analysis.grounding.currencies.find(
      (item) => String(item.recordId) === activeCurrencyId,
    )
    return (
      match?.reference ||
      match?.label ||
      analysis.proposal.extracted?.vendorBill?.currencyCode ||
      analysis.proposal.extracted?.employeeExpense?.currencyCode ||
      analysis.proposal.extracted?.currencyCode ||
      ""
    )
  }, [analysis, target, vendorBill.currencyId, expense.currencyId])

  const attachModelOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const item of FALLBACK_RECORD_MODELS) {
      seen.set(item.value, item.label)
    }
    for (const rec of analysis?.grounding.existingRecords ?? []) {
      if (!seen.has(rec.entityType)) {
        seen.set(rec.entityType, rec.entityType.replaceAll("_", " "))
      }
    }
    return Array.from(seen.entries()).map(([value, label]) => ({ value, label }))
  }, [analysis])

  const filteredExistingRecords = useMemo(() => {
    const all = analysis?.grounding.existingRecords ?? []
    if (!attachExisting.resModel) return all
    return all.filter((item) => item.entityType === attachExisting.resModel)
  }, [analysis, attachExisting.resModel])

  const handleSelectDocument = (docId: number) => {
    setSelectedDocId(docId)
    if (analysis && analysis.documentId !== docId) {
      setAnalysis(null)
      setActivePlan(null)
      setErrors({})
      setOcrOpen(false)
    }
  }

  const handleAnalyze = async (docId: number) => {
    if (validCompanyId === null) return
    setErrors({})
    setActivePlan(null)
    try {
      const result = await analyzeMutation.mutateAsync({
        companyId: validCompanyId,
        documentId: docId,
      })
      setAnalysis(result)
      setTarget(resolveProposalSummary(result).predictedTarget)
      setVendorBill(buildInitialVendorBillDraft(result))
      setExpense(buildInitialExpenseDraft(result))
      setAttachExisting(buildInitialAttachExistingDraft(result))
      setReferenceOnly({ note: "" })
    } catch {
      // Error displayed via analyzeMutation.error
    }
  }

  const handleTargetChange = (nextTarget: DocumentTriageTarget) => {
    setTarget(nextTarget)
    setErrors({})
  }

  const handlePreparePlan = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!analysis || validCompanyId === null) return

    const validationErrors =
      target === "vendor_bill"
        ? validateTriageDraft("vendor_bill", vendorBill)
        : target === "employee_expense"
          ? validateTriageDraft("employee_expense", expense)
          : target === "attach_existing"
            ? validateTriageDraft("attach_existing", attachExisting)
            : validateTriageDraft("reference_only", referenceOnly)

    setErrors(validationErrors)
    if (Object.keys(validationErrors).length > 0) {
      return
    }

    const input = buildDocumentTriagePlanInput({
      companyId: validCompanyId,
      documentId: analysis.documentId,
      target,
      vendorBill,
      expense,
      attachExisting,
      referenceOnly,
    })

    try {
      const response = await planMutation.mutateAsync(input)
      setActivePlan(response.plan)
    } catch {
      // Error displayed via planMutation.error
    }
  }

  const addVendorBillLine = () => {
    const defaultAccountId =
      analysis?.grounding.expenseAccounts[0]?.recordId != null
        ? String(analysis.grounding.expenseAccounts[0].recordId)
        : ""
    setVendorBill((prev) => ({
      ...prev,
      lines: [
        ...prev.lines,
        {
          id: `line-${Date.now()}-${prev.lines.length + 1}`,
          description: "",
          expenseAccountId: defaultAccountId,
          quantity: "1",
          unitPrice: "",
          discount: "0",
          taxId: "",
        },
      ],
    }))
  }

  const updateVendorBillLine = (
    index: number,
    patch: Partial<VendorBillDraft["lines"][number]>,
  ) => {
    setVendorBill((prev) => ({
      ...prev,
      lines: prev.lines.map((line, idx) =>
        idx === index ? { ...line, ...patch } : line,
      ),
    }))
  }

  const removeVendorBillLine = (index: number) => {
    setVendorBill((prev) => ({
      ...prev,
      lines: prev.lines.filter((_, idx) => idx !== index),
    }))
  }

  const hasValidationErrors = Object.keys(errors).length > 0

  return (
    <div
      className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-12"
      data-testid="document-triage-panel"
    >
      {/* Left pane: Unlinked documents queue + metadata + OCR preview */}
      <aside className="min-w-0 space-y-4 lg:col-span-4">
        <section className="rounded-(--panel-radius) border border-border bg-card text-card-foreground">
          <header className="flex items-center justify-between gap-2 border-b border-border px-(--panel-pad) py-(--row-pad)">
            <div className="space-y-0.5">
              <h2 className="text-base font-semibold text-foreground">
                Unlinked documents
              </h2>
              <p className="text-xs text-muted-foreground">
                Files not yet attached to an ERP record.
              </p>
            </div>
            <span className="inline-flex items-center rounded-(--control-radius) border border-border bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
              {unlinkedDocs.length}
            </span>
          </header>

          {unlinkedDocs.length === 0 ? (
            <div className="p-(--panel-pad) text-sm text-muted-foreground">
              All documents in this workspace are already linked to records.
            </div>
          ) : (
            <ul className="divide-y divide-border" aria-label="Unlinked documents queue">
              {unlinkedDocs.map((doc) => {
                const isSelected = selectedDoc?.id === doc.id
                const sizeLabel = formatFileSize(doc.fileSize)
                return (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectDocument(doc.id)}
                      className={cn(
                        "flex w-full items-start gap-2.5 px-(--panel-pad) py-(--row-pad) text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                        isSelected
                          ? "bg-accent text-accent-foreground"
                          : "hover:bg-muted/50 text-foreground",
                      )}
                    >
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-sm font-medium">{doc.name}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {doc.fileName}
                          {sizeLabel ? ` · ${sizeLabel}` : ""}
                        </p>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        {selectedDoc ? (
          <section className="space-y-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-card-foreground">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">
                Selected file
              </h3>
              <p className="break-words text-sm text-foreground">
                {selectedDoc.fileName}
              </p>
              <p className="text-xs text-muted-foreground">
                {selectedDoc.mimetype}
                {formatFileSize(selectedDoc.fileSize)
                  ? ` · ${formatFileSize(selectedDoc.fileSize)}`
                  : ""}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={validCompanyId === null || analyzeMutation.isPending}
                onClick={() => void handleAnalyze(selectedDoc.id)}
              >
                <FileSearch className="mr-1.5 h-3.5 w-3.5" />
                {analyzeMutation.isPending
                  ? "Analyzing…"
                  : "Analyze with AI Triage"}
              </Button>
              {onOpenViewer ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenViewer(selectedDoc.raw)}
                >
                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                  Open full viewer
                </Button>
              ) : null}
            </div>

            {proposalSummary &&
            (proposalSummary.extractedText ||
              proposalSummary.citations.length > 0) ? (
              <div className="border-t border-border pt-3">
                <button
                  type="button"
                  aria-expanded={ocrOpen}
                  onClick={() => setOcrOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 rounded-(--control-radius) py-1 text-left text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <span>Extracted OCR text & page citations</span>
                  {ocrOpen ? (
                    <ChevronDown className="h-4 w-4 shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0" />
                  )}
                </button>
                {ocrOpen ? (
                  <div className="mt-2 space-y-2">
                    {proposalSummary.citations.length > 0 ? (
                      <ul className="space-y-1.5">
                        {proposalSummary.citations.map((citation, idx) => (
                          <li
                            key={`${citation.pageNumber ?? "p"}-${idx}`}
                            className="rounded-(--control-radius) border border-border bg-muted/40 p-(--panel-pad) text-xs text-foreground"
                          >
                            <span className="font-medium">
                              {citation.pageNumber != null
                                ? `Page ${citation.pageNumber}`
                                : "Excerpt"}
                              {citation.field ? ` · ${citation.field}` : ""}
                              :{" "}
                            </span>
                            <span className="text-muted-foreground">
                              {citation.quote}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {proposalSummary.extractedText ? (
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-(--control-radius) border border-border bg-muted/30 p-(--panel-pad) font-mono text-xs text-foreground">
                        {proposalSummary.extractedText}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
      </aside>

      {/* Right pane: Classification banner, guardrails, inline-validated form, ReviewedPlanPanel */}
      <div className="min-w-0 space-y-4 lg:col-span-8">
        {validCompanyId === null ? (
          <section
            role="status"
            className="rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-sm text-muted-foreground"
          >
            Select an active operating company before running AI document triage.
          </section>
        ) : null}

        {analyzeMutation.isError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-(--panel-radius) border border-destructive bg-destructive/10 p-(--panel-pad) text-sm text-destructive"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {analyzeMutation.error instanceof Error
                ? analyzeMutation.error.message
                : "Document triage analysis failed."}
            </span>
          </div>
        ) : null}

        {!analysis ? (
          <section className="rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-card-foreground">
            <h2 className="text-base font-semibold text-foreground">
              AI document triage
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Select an unlinked file on the left and choose Analyze with AI
              Triage to extract structured fields, verify duplicate/period
              guardrails, and prepare a reviewed ERP plan.
            </p>
          </section>
        ) : (
          <>
            {/* Predicted module banner + target switcher */}
            <section className="space-y-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-card-foreground">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-foreground">
                      Suggested destination:{" "}
                      {targetLabel(
                        proposalSummary?.predictedTarget ?? "reference_only",
                      )}
                    </h2>
                    {typeof analysis.proposal.confidence === "number" ? (
                      <span className="inline-flex items-center rounded-(--control-radius) border border-border bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                        {Math.round(analysis.proposal.confidence * 100)}%
                        confidence
                      </span>
                    ) : null}
                    {analysis.proposal.extractionMode ? (
                      <span className="inline-flex items-center rounded-(--control-radius) border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {analysis.proposal.extractionMode.replaceAll("_", " ")}
                      </span>
                    ) : null}
                  </div>
                  {proposalSummary?.rationale ? (
                    <p className="text-sm text-muted-foreground">
                      {proposalSummary.rationale}
                    </p>
                  ) : null}
                </div>
              </div>

              {proposalSummary?.ambiguityNote ? (
                <div
                  role="status"
                  className="rounded-(--panel-radius) border border-info bg-info/10 p-(--panel-pad) text-xs text-info"
                >
                  {proposalSummary.ambiguityNote}
                </div>
              ) : null}

              {proposalSummary && proposalSummary.citations.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {proposalSummary.citations.slice(0, 4).map((citation, idx) => (
                    <span
                      key={`${citation.pageNumber ?? "cite"}-${idx}`}
                      className="inline-flex max-w-full items-center gap-1 rounded-(--control-radius) border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
                    >
                      <span className="font-medium text-foreground">
                        {citation.pageNumber != null
                          ? `p.${citation.pageNumber}`
                          : "Source"}
                      </span>
                      <span className="truncate">{citation.quote}</span>
                    </span>
                  ))}
                </div>
              ) : null}

              <div
                role="radiogroup"
                aria-label="Triage destination"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {TARGET_OPTIONS.map((option) => {
                  const active = target === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleTargetChange(option.value)}
                      className={cn(
                        "rounded-(--control-radius) border px-(--panel-pad) py-(--row-pad) text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                        active
                          ? "border-primary bg-accent text-accent-foreground"
                          : "border-border bg-background text-foreground hover:bg-muted/50",
                      )}
                    >
                      <div className="text-sm font-semibold">{option.label}</div>
                      <div className="text-xs text-muted-foreground">
                        {option.description}
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Guardrail alerts */}
            {guardrailAlerts.length > 0 ? (
              <section
                aria-label="Guardrail alerts"
                className="space-y-2"
              >
                {guardrailAlerts.map((alert) => {
                  const toneClass =
                    alert.severity === "error"
                      ? "border-destructive bg-destructive/10 text-destructive"
                      : alert.severity === "info"
                        ? "border-info bg-info/10 text-info"
                        : "border-warning bg-warning/10 text-warning"
                  return (
                    <div
                      key={alert.id}
                      role="alert"
                      className={cn(
                        "flex items-start justify-between gap-3 rounded-(--panel-radius) border p-(--panel-pad) text-xs",
                        toneClass,
                      )}
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="space-y-0.5">
                          <p className="font-semibold">{alert.title}</p>
                          <p>{alert.message}</p>
                        </div>
                      </div>
                      {alert.href ? (
                        <a
                          href={alert.href}
                          className="inline-flex shrink-0 items-center gap-1 rounded-(--control-radius) font-medium underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span>Inspect</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : null}
                    </div>
                  )
                })}
              </section>
            ) : null}

            {/* Inline-validated triage form */}
            <form
              noValidate
              onSubmit={(event) => void handlePreparePlan(event)}
              className="space-y-4 rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-card-foreground"
            >
              <header className="border-b border-border pb-3">
                <h3 className="text-base font-semibold text-foreground">
                  {targetLabel(target)} details
                </h3>
                <p className="text-xs text-muted-foreground">
                  Verify grounded ERP pickers and values before preparing the
                  reviewed plan.
                </p>
              </header>

              {hasValidationErrors ? (
                <div
                  role="alert"
                  className="rounded-(--panel-radius) border border-destructive bg-destructive/10 p-(--panel-pad) text-xs text-destructive"
                >
                  Fix the highlighted fields below before preparing the reviewed
                  plan.
                </div>
              ) : null}

              {planMutation.isError ? (
                <div
                  role="alert"
                  className="rounded-(--panel-radius) border border-destructive bg-destructive/10 p-(--panel-pad) text-xs text-destructive"
                >
                  {planMutation.error instanceof Error
                    ? planMutation.error.message
                    : "Unable to prepare reviewed plan."}
                </div>
              ) : null}

              {/* Vendor Bill form */}
              {target === "vendor_bill" ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-vendor"
                        className="block text-xs font-medium text-foreground"
                      >
                        Vendor
                      </label>
                      <select
                        id="triage-bill-vendor"
                        value={vendorBill.partnerId}
                        aria-invalid={Boolean(errors.partnerId)}
                        aria-describedby={
                          errors.partnerId ? "triage-bill-vendor-err" : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            partnerId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.partnerId && "border-destructive",
                        )}
                      >
                        <option value="">Select vendor…</option>
                        {analysis.grounding.vendors.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-bill-vendor-err"
                        message={errors.partnerId}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-journal"
                        className="block text-xs font-medium text-foreground"
                      >
                        Purchase journal
                      </label>
                      <select
                        id="triage-bill-journal"
                        value={vendorBill.journalId}
                        aria-invalid={Boolean(errors.journalId)}
                        aria-describedby={
                          errors.journalId ? "triage-bill-journal-err" : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            journalId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.journalId && "border-destructive",
                        )}
                      >
                        <option value="">Select journal…</option>
                        {analysis.grounding.journals.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-bill-journal-err"
                        message={errors.journalId}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-payable"
                        className="block text-xs font-medium text-foreground"
                      >
                        Payable account
                      </label>
                      <select
                        id="triage-bill-payable"
                        value={vendorBill.payableAccountId}
                        aria-invalid={Boolean(errors.payableAccountId)}
                        aria-describedby={
                          errors.payableAccountId
                            ? "triage-bill-payable-err"
                            : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            payableAccountId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.payableAccountId && "border-destructive",
                        )}
                      >
                        <option value="">Select payable account…</option>
                        {analysis.grounding.payableAccounts.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-bill-payable-err"
                        message={errors.payableAccountId}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-currency"
                        className="block text-xs font-medium text-foreground"
                      >
                        Currency
                      </label>
                      <select
                        id="triage-bill-currency"
                        value={vendorBill.currencyId}
                        aria-invalid={Boolean(errors.currencyId)}
                        aria-describedby={
                          errors.currencyId
                            ? "triage-bill-currency-err"
                            : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            currencyId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.currencyId && "border-destructive",
                        )}
                      >
                        <option value="">Select currency…</option>
                        {analysis.grounding.currencies.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-bill-currency-err"
                        message={errors.currencyId}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-date"
                        className="block text-xs font-medium text-foreground"
                      >
                        Bill date
                      </label>
                      <Input
                        id="triage-bill-date"
                        type="date"
                        value={vendorBill.invoiceDate}
                        aria-invalid={Boolean(errors.invoiceDate)}
                        aria-describedby={
                          errors.invoiceDate ? "triage-bill-date-err" : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            invoiceDate: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-bill-date-err"
                        message={errors.invoiceDate}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-bill-due-date"
                        className="block text-xs font-medium text-foreground"
                      >
                        Due date (optional)
                      </label>
                      <Input
                        id="triage-bill-due-date"
                        type="date"
                        value={vendorBill.dueDate}
                        aria-invalid={Boolean(errors.dueDate)}
                        aria-describedby={
                          errors.dueDate ? "triage-bill-due-date-err" : undefined
                        }
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            dueDate: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-bill-due-date-err"
                        message={errors.dueDate}
                      />
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <label
                        htmlFor="triage-bill-ref"
                        className="block text-xs font-medium text-foreground"
                      >
                        Vendor bill reference
                      </label>
                      <Input
                        id="triage-bill-ref"
                        type="text"
                        value={vendorBill.reference}
                        placeholder="e.g. INV-2026-009"
                        onChange={(e) =>
                          setVendorBill((prev) => ({
                            ...prev,
                            reference: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>

                  {/* Editable line items table */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold text-foreground">
                        Line items
                      </h4>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={addVendorBillLine}
                      >
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Add line
                      </Button>
                    </div>

                    <FieldError id="triage-bill-lines-err" message={errors.lines} />

                    <div className="overflow-x-auto rounded-(--panel-radius) border border-border">
                      <table className="w-full min-w-[44rem] border-collapse text-left text-xs">
                        <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                          <tr>
                            <th className="px-2.5 py-2 font-medium">Description</th>
                            <th className="px-2.5 py-2 font-medium">Expense account</th>
                            <th className="w-20 px-2.5 py-2 font-medium">Qty</th>
                            <th className="w-28 px-2.5 py-2 font-medium">Unit price</th>
                            <th className="w-20 px-2.5 py-2 font-medium">Disc %</th>
                            <th className="w-36 px-2.5 py-2 font-medium">Tax</th>
                            <th className="w-24 px-2.5 py-2 text-right font-medium">
                              Subtotal
                            </th>
                            <th className="w-10 px-2 py-2" aria-label="Remove line" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {vendorBill.lines.map((line, idx) => {
                            const descErr = errors[`lines.${idx}.description`]
                            const acctErr = errors[`lines.${idx}.expenseAccountId`]
                            const qtyErr = errors[`lines.${idx}.quantity`]
                            const priceErr = errors[`lines.${idx}.unitPrice`]
                            const discErr = errors[`lines.${idx}.discount`]
                            const totalErr = errors[`lines.${idx}.total`]
                            return (
                              <tr key={line.id} className="align-top">
                                <td className="px-2 py-2 space-y-1">
                                  <Input
                                    aria-label={`Line ${idx + 1} description`}
                                    value={line.description}
                                    aria-invalid={Boolean(descErr)}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        description: e.target.value,
                                      })
                                    }
                                  />
                                  <FieldError
                                    id={`triage-line-desc-err-${idx}`}
                                    message={descErr}
                                  />
                                </td>
                                <td className="px-2 py-2 space-y-1">
                                  <select
                                    aria-label={`Line ${idx + 1} expense account`}
                                    value={line.expenseAccountId}
                                    aria-invalid={Boolean(acctErr)}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        expenseAccountId: e.target.value,
                                      })
                                    }
                                    className={cn(
                                      SELECT_CLASSES,
                                      acctErr && "border-destructive",
                                    )}
                                  >
                                    <option value="">Select account…</option>
                                    {analysis.grounding.expenseAccounts.map(
                                      (acct) => (
                                        <option
                                          key={acct.candidateId}
                                          value={String(acct.recordId)}
                                        >
                                          {candidateOptionLabel(acct)}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                  <FieldError
                                    id={`triage-line-acct-err-${idx}`}
                                    message={acctErr}
                                  />
                                </td>
                                <td className="px-2 py-2 space-y-1">
                                  <Input
                                    type="number"
                                    step="any"
                                    min="0"
                                    aria-label={`Line ${idx + 1} quantity`}
                                    value={line.quantity}
                                    aria-invalid={Boolean(qtyErr)}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        quantity: e.target.value,
                                      })
                                    }
                                  />
                                  <FieldError
                                    id={`triage-line-qty-err-${idx}`}
                                    message={qtyErr}
                                  />
                                </td>
                                <td className="px-2 py-2 space-y-1">
                                  <Input
                                    type="number"
                                    step="any"
                                    min="0"
                                    aria-label={`Line ${idx + 1} unit price`}
                                    value={line.unitPrice}
                                    aria-invalid={Boolean(priceErr)}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        unitPrice: e.target.value,
                                      })
                                    }
                                  />
                                  <FieldError
                                    id={`triage-line-price-err-${idx}`}
                                    message={priceErr}
                                  />
                                </td>
                                <td className="px-2 py-2 space-y-1">
                                  <Input
                                    type="number"
                                    step="any"
                                    min="0"
                                    max="99.99"
                                    aria-label={`Line ${idx + 1} discount`}
                                    value={line.discount}
                                    aria-invalid={Boolean(discErr)}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        discount: e.target.value,
                                      })
                                    }
                                  />
                                  <FieldError
                                    id={`triage-line-disc-err-${idx}`}
                                    message={discErr}
                                  />
                                </td>
                                <td className="px-2 py-2">
                                  <select
                                    aria-label={`Line ${idx + 1} tax`}
                                    value={line.taxId}
                                    onChange={(e) =>
                                      updateVendorBillLine(idx, {
                                        taxId: e.target.value,
                                      })
                                    }
                                    className={SELECT_CLASSES}
                                  >
                                    <option value="">No tax</option>
                                    {analysis.grounding.taxes.map((tax) => (
                                      <option
                                        key={tax.candidateId}
                                        value={String(tax.recordId)}
                                      >
                                        {candidateOptionLabel(tax)}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="px-2.5 py-2 text-right font-medium tabular-nums text-foreground">
                                  <div>
                                    {(billTotals.lineSubtotals[idx] ?? 0).toFixed(2)}
                                  </div>
                                  <FieldError
                                    id={`triage-line-total-err-${idx}`}
                                    message={totalErr}
                                  />
                                </td>
                                <td className="px-2 py-2">
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Remove line ${idx + 1}`}
                                    disabled={vendorBill.lines.length <= 1}
                                    onClick={() => removeVendorBillLine(idx)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-4 rounded-(--panel-radius) border border-border bg-muted/30 px-(--panel-pad) py-(--row-pad) text-sm">
                      <span className="text-muted-foreground">
                        Subtotal:{" "}
                        <strong className="tabular-nums text-foreground">
                          {billTotals.subtotal.toFixed(2)}{" "}
                          {selectedCurrencyCode}
                        </strong>
                      </span>
                      <span className="text-muted-foreground">
                        Total:{" "}
                        <strong className="tabular-nums text-foreground">
                          {billTotals.total.toFixed(2)} {selectedCurrencyCode}
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Employee Expense form */}
              {target === "employee_expense" ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-employee"
                        className="block text-xs font-medium text-foreground"
                      >
                        Employee
                      </label>
                      <select
                        id="triage-exp-employee"
                        value={expense.employeeId}
                        aria-invalid={Boolean(errors.employeeId)}
                        aria-describedby={
                          errors.employeeId ? "triage-exp-employee-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            employeeId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.employeeId && "border-destructive",
                        )}
                      >
                        <option value="">Select employee…</option>
                        {analysis.grounding.employees.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-exp-employee-err"
                        message={errors.employeeId}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-currency"
                        className="block text-xs font-medium text-foreground"
                      >
                        Currency
                      </label>
                      <select
                        id="triage-exp-currency"
                        value={expense.currencyId}
                        aria-invalid={Boolean(errors.currencyId)}
                        aria-describedby={
                          errors.currencyId ? "triage-exp-currency-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            currencyId: e.target.value,
                          }))
                        }
                        className={cn(
                          SELECT_CLASSES,
                          errors.currencyId && "border-destructive",
                        )}
                      >
                        <option value="">Select currency…</option>
                        {analysis.grounding.currencies.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-exp-currency-err"
                        message={errors.currencyId}
                      />
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <label
                        htmlFor="triage-exp-description"
                        className="block text-xs font-medium text-foreground"
                      >
                        Description
                      </label>
                      <Input
                        id="triage-exp-description"
                        type="text"
                        value={expense.description}
                        aria-invalid={Boolean(errors.description)}
                        aria-describedby={
                          errors.description ? "triage-exp-description-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            description: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-exp-description-err"
                        message={errors.description}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-date"
                        className="block text-xs font-medium text-foreground"
                      >
                        Expense date
                      </label>
                      <Input
                        id="triage-exp-date"
                        type="date"
                        value={expense.date}
                        aria-invalid={Boolean(errors.date)}
                        aria-describedby={
                          errors.date ? "triage-exp-date-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            date: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-exp-date-err"
                        message={errors.date}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-ref"
                        className="block text-xs font-medium text-foreground"
                      >
                        Receipt reference (optional)
                      </label>
                      <Input
                        id="triage-exp-ref"
                        type="text"
                        value={expense.reference}
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            reference: e.target.value,
                          }))
                        }
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-amount"
                        className="block text-xs font-medium text-foreground"
                      >
                        Unit amount
                      </label>
                      <Input
                        id="triage-exp-amount"
                        type="number"
                        step="any"
                        min="0"
                        value={expense.unitAmount}
                        aria-invalid={Boolean(errors.unitAmount)}
                        aria-describedby={
                          errors.unitAmount ? "triage-exp-amount-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            unitAmount: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-exp-amount-err"
                        message={errors.unitAmount}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-qty"
                        className="block text-xs font-medium text-foreground"
                      >
                        Quantity
                      </label>
                      <Input
                        id="triage-exp-qty"
                        type="number"
                        step="any"
                        min="0"
                        value={expense.quantity}
                        aria-invalid={Boolean(errors.quantity)}
                        aria-describedby={
                          errors.quantity ? "triage-exp-qty-err" : undefined
                        }
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            quantity: e.target.value,
                          }))
                        }
                      />
                      <FieldError
                        id="triage-exp-qty-err"
                        message={errors.quantity}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-category"
                        className="block text-xs font-medium text-foreground"
                      >
                        Expense category (optional)
                      </label>
                      <select
                        id="triage-exp-category"
                        value={expense.categoryId}
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            categoryId: e.target.value,
                          }))
                        }
                        className={SELECT_CLASSES}
                      >
                        <option value="">No category</option>
                        {analysis.grounding.expenseCategories.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-exp-sheet"
                        className="block text-xs font-medium text-foreground"
                      >
                        Expense sheet (optional)
                      </label>
                      <select
                        id="triage-exp-sheet"
                        value={expense.expenseSheetId}
                        onChange={(e) =>
                          setExpense((prev) => ({
                            ...prev,
                            expenseSheetId: e.target.value,
                          }))
                        }
                        className={SELECT_CLASSES}
                      >
                        <option value="">Standalone expense</option>
                        {analysis.grounding.expenseSheets.map((item) => (
                          <option key={item.candidateId} value={String(item.recordId)}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center justify-end rounded-(--panel-radius) border border-border bg-muted/30 px-(--panel-pad) py-(--row-pad) text-sm">
                    <span className="text-muted-foreground">
                      Total:{" "}
                      <strong className="tabular-nums text-foreground">
                        {expenseTotal.toFixed(2)} {selectedCurrencyCode}
                      </strong>
                    </span>
                  </div>
                </div>
              ) : null}

              {/* Attach Existing Record form */}
              {target === "attach_existing" ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="triage-attach-model"
                        className="block text-xs font-medium text-foreground"
                      >
                        Record type
                      </label>
                      <select
                        id="triage-attach-model"
                        value={attachExisting.resModel}
                        aria-invalid={Boolean(errors.resModel)}
                        aria-describedby={
                          errors.resModel ? "triage-attach-model-err" : undefined
                        }
                        onChange={(e) => {
                          const nextModel = e.target.value
                          const firstMatch =
                            analysis.grounding.existingRecords.find(
                              (item) => item.entityType === nextModel,
                            )
                          setAttachExisting((prev) => ({
                            ...prev,
                            resModel: nextModel,
                            selectedCandidateId: firstMatch?.candidateId ?? "",
                            resId: firstMatch ? String(firstMatch.recordId) : "",
                          }))
                        }}
                        className={cn(
                          SELECT_CLASSES,
                          errors.resModel && "border-destructive",
                        )}
                      >
                        <option value="">Select record type…</option>
                        {attachModelOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-attach-model-err"
                        message={errors.resModel}
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="triage-attach-record"
                        className="block text-xs font-medium text-foreground"
                      >
                        Target record
                      </label>
                      <select
                        id="triage-attach-record"
                        value={attachExisting.selectedCandidateId}
                        aria-invalid={Boolean(errors.resId)}
                        aria-describedby={
                          errors.resId ? "triage-attach-record-err" : undefined
                        }
                        onChange={(e) => {
                          const candidateId = e.target.value
                          const chosen =
                            analysis.grounding.existingRecords.find(
                              (item) => item.candidateId === candidateId,
                            )
                          setAttachExisting((prev) => ({
                            ...prev,
                            selectedCandidateId: candidateId,
                            resModel: chosen?.entityType ?? prev.resModel,
                            resId: chosen ? String(chosen.recordId) : "",
                          }))
                        }}
                        className={cn(
                          SELECT_CLASSES,
                          errors.resId && "border-destructive",
                        )}
                      >
                        <option value="">Select existing record…</option>
                        {filteredExistingRecords.map((item) => (
                          <option key={item.candidateId} value={item.candidateId}>
                            {candidateOptionLabel(item)}
                          </option>
                        ))}
                      </select>
                      <FieldError
                        id="triage-attach-record-err"
                        message={errors.resId}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="triage-attach-note"
                      className="block text-xs font-medium text-foreground"
                    >
                      Attachment note (optional)
                    </label>
                    <textarea
                      id="triage-attach-note"
                      rows={2}
                      value={attachExisting.note}
                      placeholder="Add context for why this document belongs to the selected record"
                      onChange={(e) =>
                        setAttachExisting((prev) => ({
                          ...prev,
                          note: e.target.value,
                        }))
                      }
                      className={TEXTAREA_CLASSES}
                    />
                  </div>
                </div>
              ) : null}

              {/* Keep as Reference form */}
              {target === "reference_only" ? (
                <div className="space-y-1">
                  <label
                    htmlFor="triage-keep-note"
                    className="block text-xs font-medium text-foreground"
                  >
                    Reference note (optional)
                  </label>
                  <textarea
                    id="triage-keep-note"
                    rows={3}
                    value={referenceOnly.note}
                    placeholder="Record why this file is kept for reference only"
                    onChange={(e) => setReferenceOnly({ note: e.target.value })}
                    className={TEXTAREA_CLASSES}
                  />
                </div>
              ) : null}

              <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                <Button
                  type="submit"
                  disabled={validCompanyId === null || planMutation.isPending}
                >
                  {planMutation.isPending
                    ? "Preparing plan…"
                    : "Prepare Reviewed Plan"}
                </Button>
              </footer>
            </form>

            {/* Persisted ReviewedPlanPanel rendered directly below once prepared */}
            {activePlan ? (
              <ReviewedPlanPanel
                plan={activePlan}
                onPlanChange={setActivePlan}
                onCompleted={() => onCompleted?.()}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
