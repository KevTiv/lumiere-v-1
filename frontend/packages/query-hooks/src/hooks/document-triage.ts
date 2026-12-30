"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage } from "@lumiere/api-client/response-error"

import { apiFetch } from "../http"
import { reviewedPlansQueryKey, type ReviewedPlanDto } from "./reviewed-plans"

export type DocumentTriageTarget =
  | "vendor_bill"
  | "employee_expense"
  | "attach_existing"
  | "reference_only"

export interface ScopedCandidateDto {
  candidateId: string
  organizationId?: number
  companyId?: number
  entityType: string
  recordId: number
  label: string
  reference?: string | null
  subtitle?: string | null
  score?: number | null
}

export interface DocumentTriageFieldCitation {
  pageIndex: number
  quote: string
}

export interface DocumentTriageCitation {
  page?: number | null
  pageIndex?: number | null
  excerpt?: string | null
  quote?: string | null
  field?: string | null
  chunkIndex?: number | null
}

export interface DocumentTriageTargetCandidate {
  targetKey: string
  rationale: string
  ambiguityNote?: string | null
  citations?: DocumentTriageFieldCitation[]
}

export interface DocumentTriageExtractedLine {
  description: string
  skuHint?: string | null
  quantity?: number | null
  unitPrice?: number | null
  discount?: number | null
  taxRateHint?: number | null
  lineTotal?: number | null
  subtotal?: number | null
  taxRate?: number | null
  taxLabel?: string | null
  accountHint?: string | null
}

export interface VendorBillExtractionDto {
  vendorName?: string | null
  vendorTaxId?: string | null
  vendorIban?: string | null
  invoiceNumber?: string | null
  invoiceDate?: string | null
  dueDate?: string | null
  currencyCode?: string | null
  poReference?: string | null
  subtotal?: number | null
  taxTotal?: number | null
  grandTotal?: number | null
  lines?: DocumentTriageExtractedLine[]
  citations?: Record<string, DocumentTriageFieldCitation>
}

export interface ExpenseReceiptExtractionDto {
  merchantName?: string | null
  date?: string | null
  currencyCode?: string | null
  totalAmount?: number | null
  taxAmount?: number | null
  categoryHint?: string | null
  paymentMethodHint?: string | null
  description?: string | null
  lines?: DocumentTriageExtractedLine[]
  citations?: Record<string, DocumentTriageFieldCitation>
}

export interface ExistingRecordHintsDto {
  referenceNumbers?: string[]
  partnerName?: string | null
  date?: string | null
  amount?: number | null
}

export interface DocumentTriageExtractedPayload {
  vendorBill?: VendorBillExtractionDto | null
  employeeExpense?: ExpenseReceiptExtractionDto | null
  existingRecordHints?: ExistingRecordHintsDto | null
  // Optional flat compatibility fields
  vendorName?: string | null
  vendorTaxId?: string | null
  invoiceNumber?: string | null
  reference?: string | null
  invoiceDate?: string | null
  dueDate?: string | null
  currencyCode?: string | null
  subtotalAmount?: number | null
  taxAmount?: number | null
  totalAmount?: number | null
  employeeName?: string | null
  expenseDescription?: string | null
  expenseDate?: string | null
  expenseCategoryHint?: string | null
  lines?: DocumentTriageExtractedLine[]
}

export interface DocumentTriageProposal {
  documentId?: number
  versionId?: number
  sourceSha256?: string
  recommendedTarget?: string
  predictedTarget?: string
  intentMode?: string
  multiDocumentWarning?: boolean
  confidence?: number | null
  rationale?: string | null
  ambiguityNote?: string | null
  candidates?: DocumentTriageTargetCandidate[]
  extracted?: DocumentTriageExtractedPayload | null
  citations?: DocumentTriageCitation[]
  extractedText?: string | null
  model?: string
  runId?: number | null
  extractionMode?: string
}

export interface DocumentTriageGrounding {
  vendors: ScopedCandidateDto[]
  journals: ScopedCandidateDto[]
  payableAccounts: ScopedCandidateDto[]
  expenseAccounts: ScopedCandidateDto[]
  taxes: ScopedCandidateDto[]
  currencies: ScopedCandidateDto[]
  employees: ScopedCandidateDto[]
  expenseCategories: ScopedCandidateDto[]
  expenseSheets: ScopedCandidateDto[]
  existingRecords: ScopedCandidateDto[]
}

export interface DocumentTriageWarningDetail {
  code?: string
  message: string
  severity?: "warning" | "error" | "info"
  existingRecordId?: number | null
  existingRecordHref?: string | null
}

export interface DocumentTriageWarnings {
  duplicateFileChecksum?: DocumentTriageWarningDetail | string | null
  duplicateBusinessRecord?: DocumentTriageWarningDetail | string | null
  arithmeticMismatch?: DocumentTriageWarningDetail | string | null
  closedPeriod?: DocumentTriageWarningDetail | string | null
  multiDocumentPdf?: DocumentTriageWarningDetail | string | boolean | null
  additional?: DocumentTriageWarningDetail[]
}

export interface DocumentTriageAnalysis {
  documentId: number
  versionId?: number | null
  companyId: number
  fileName?: string | null
  mimeType?: string | null
  contentType?: string | null
  checksum?: string | null
  sourceSha256?: string | null
  pageCount?: number | null
  extractedText?: string | null
  proposal: DocumentTriageProposal
  grounding: DocumentTriageGrounding
  warnings: DocumentTriageWarnings
}

export interface DocumentTriageAnalyzeInput {
  companyId: number
  documentId: number
}

export interface DocumentTriageVendorBillLineInput {
  description: string
  expenseAccountId: number
  quantity: number
  unitPrice: number
  discount: number
  taxIds: number[]
}

export interface DocumentTriageVendorBillPayload {
  partnerId: number
  journalId: number
  payableAccountId: number
  currencyId: number
  invoiceDate: string
  dueDate?: string | null
  reference?: string | null
  lines: DocumentTriageVendorBillLineInput[]
}

export interface DocumentTriageExpensePayload {
  employeeId: number
  description: string
  date: string
  currencyId: number
  unitAmount: number
  quantity: number
  categoryId?: number | null
  expenseSheetId?: number | null
  reference?: string | null
}

export interface DocumentTriageAttachExistingPayload {
  resModel: string
  resId: number
  note?: string | null
}

export interface DocumentTriageReferenceOnlyPayload {
  note?: string | null
}

export type DocumentTriagePlanInput =
  | {
      companyId: number
      documentId: number
      target: "vendor_bill"
      vendorBill: DocumentTriageVendorBillPayload
    }
  | {
      companyId: number
      documentId: number
      target: "employee_expense"
      expense: DocumentTriageExpensePayload
    }
  | {
      companyId: number
      documentId: number
      target: "attach_existing"
      attachExisting: DocumentTriageAttachExistingPayload
    }
  | {
      companyId: number
      documentId: number
      target: "reference_only"
      referenceOnly?: DocumentTriageReferenceOnlyPayload
    }

export interface DocumentTriagePlanResponse {
  plan: ReviewedPlanDto
}

function unwrapPlanResponse(payload: unknown): DocumentTriagePlanResponse {
  if (payload && typeof payload === "object") {
    const obj = payload as { plan?: unknown; result?: { plan?: unknown } }
    if (obj.plan && typeof obj.plan === "object") {
      return { plan: obj.plan as ReviewedPlanDto }
    }
    if (obj.result?.plan && typeof obj.result.plan === "object") {
      return { plan: obj.result.plan as ReviewedPlanDto }
    }
  }
  throw new Error("Unexpected response while preparing document triage plan")
}

export function useAnalyzeDocumentTriage() {
  return useMutation<DocumentTriageAnalysis, Error, DocumentTriageAnalyzeInput>({
    mutationFn: async (input) => {
      const response = await apiFetch("/api/documents/triage/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        cache: "no-store",
      })
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response))
      }
      return (await response.json()) as DocumentTriageAnalysis
    },
  })
}

export function useCreateDocumentTriagePlan() {
  const queryClient = useQueryClient()

  return useMutation<DocumentTriagePlanResponse, Error, DocumentTriagePlanInput>({
    mutationFn: async (input) => {
      const response = await apiFetch("/api/documents/triage/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        cache: "no-store",
      })
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response))
      }
      return unwrapPlanResponse(await response.json())
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: reviewedPlansQueryKey(variables.companyId),
      })
    },
  })
}
