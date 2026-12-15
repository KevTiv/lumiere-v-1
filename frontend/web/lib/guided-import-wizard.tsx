"use client"

import { hasUnresolvedImportChoices, reviewImportMapping } from "@lumiere/erp-shared/csv-import-transform"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@lumiere/ui/components/alert-dialog"
import { FileIdentity } from "@lumiere/ui/components/file-identity"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { FileUploadField } from "@lumiere/ui/components/file-upload-field"
import Link from "next/link"
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useReducer, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceImportTargetVisible } from "@lumiere/ui/lib/workspace-profile"
import { useTranslation } from "@lumiere/i18n"
import { assertCsvSafeForAi, parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useTrackedCsvImport } from "@lumiere/query-hooks/hooks/tracked-csv-import"
import { csvImportInvalidatesQuery, fetchCsvImportReceipt, supportsSavedNativeImport, supportsSubmittedRows, type CsvImportReceipt, type CsvImportRequest } from "@lumiere/query-hooks/hooks/csv-import-request"
import { reduceImportSourceAdmission, sourceAdmissionForScope } from "./import-source-admission"
import { previewSubmittedReview } from "./submitted-import-preview"
import { approvedMasterDataRows, startDurableImportRun } from "./durable-import-request"
import { gatewayPriceMapping, guidedPriceAnalysis, nativePriceMapping } from "./guided-product-mapping"
import { buildGuidedImportCsv, guidedCustomColumns, guidedImportRequest, standardImportMapping, trackedImportEntity } from "./guided-import-request"
import { clearImportRecovery, importRecoveryKey, readImportRecovery, retainImportRequest, type ImportRecoveryScope } from "./guided-import-recovery"
import { previewPreparedProducts, type ProductImportReference } from "./prepared-product-preview"
import { existingProduct, productPreviewDigest } from "./reviewed-product-import"
import { rollbackReviewedImport } from "./reviewed-import-rollback"
import { previewPreparedLocations } from "./prepared-location-preview"
import { previewPreparedContacts } from "./prepared-contact-preview"
import { useProductCategories } from "@lumiere/query-hooks/hooks/inventory/products"
import { useUoms } from "@lumiere/query-hooks/hooks/inventory/uom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@/lib/api-fetch"
import { SubmittedImportLinks } from "./submitted-import-links"
import { REVIEW_TARGETS, reviewDatasetFromCsv, type ReviewedImportSource } from "./import-review-model"
import { resetHistoryQueries } from "./history-data"
import {
  useAnalyzeImportMapping,
  usePreviewImportMapping,
  type ImportAnalyzeResponse,
  type ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"
import {
  importMappingTemplateMatchesHeaders,
  templatesForEntity,
  useDeleteImportMappingTemplate,
  useFinalizeImportAssistantJob,
  useImportMappingTemplates,
  useSaveImportMappingTemplate,
  type ImportMappingTemplateRow,
} from "@lumiere/query-hooks/hooks/import-mapping-templates"
import {
  jobsForEntity,
  useExactImportJob,
  useExactImportJobErrors,
  useImportJobs,
  useRollbackImportJob,
  canRollbackImportJob,
  type ImportJobRow,
} from "@lumiere/query-hooks/hooks/import-jobs"
import {
  FormModal,
  ImportJobStatusPanel,
  ImportMappingTable,
  ImportPreviewGrid,
  mappingRecordFromAnalysis,
  priorMappingsFromTemplate,
  selectedTemplateRow,
  type FormConfig,
} from "@lumiere/ui"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { phCapture } from "@/lib/posthog-browser"
import { useImportDuplicateReview } from "./use-import-duplicate-review"
import type { ImportDuplicateReason, ImportDuplicateField } from "./import-duplicate-detection"
import {
  IMPORT_ENTITY_GROUPS,
  WIZARD_IMPORT_ENTITIES,
  wizardEntitiesForGroup,
  wizardEntityByKey,
  type ImportEntityOption,
} from "@/lib/import-entities"
import {
  filterMappingForHeaders,
  inspectImportFile,
  type WorkbookWorksheetChoices,
  type SelectedWorksheet,
  type CsvSourceDelimiter,
} from "@/lib/import-spreadsheet-file"
import { SalesWorkbookFormulaReview, type PendingWorkbookReview } from "./sales-workbook-formula-review"
import { previewAllImportRows } from "@/lib/import-preview-batches"
import { fetchSaleOrderCustomFields } from "@/lib/sale-order-custom-fields"
import {
  applySaleOrderWorkbook, clearWorkbookProposalPointer, listSaleOrderWorkbooks,
  previewSaleOrderWorkbook, readSaleOrderWorkbook, readSaleOrderWorkbookProposal, readWorkbookProposalPointer,
  retainWorkbookProposalPointer, salesWorkbookQueryKey, workbookKeyIssues, workbookSourceHref,
  type WorkbookRevisionProposal, type WorkbookRevisionReceipt,
} from "./guided-import-workbook"
import { GuidedWorkbookConnection, GuidedWorkbookKey, GuidedWorkbookRevision } from "./guided-import-workbook-panel"
import { WorkbookWritebackPanel } from "./workbook-writeback-panel"
import { WorkbookRemoteSource } from "../components/workbook-remote-source"

/** Radix Select cannot use "" as an item value; stands in for "no template". */
const NO_TEMPLATE = "__none__"

type WizardStep = "upload" | "analyze" | "map" | "preview" | "import"

function importJobCount(job: ImportJobRow, camel: keyof ImportJobRow, snake: keyof ImportJobRow) {
  return Number(job[camel] ?? job[snake] ?? 0)
}

function clearWorkbookProposalLocation() {
  const location = new URL(window.location.href)
  if (!location.searchParams.has("proposalId")) return
  location.searchParams.delete("proposalId")
  window.history.replaceState(window.history.state, "", location)
}

const duplicateReasonKeys = {
  sku: "settings.import.duplicateReason.sku",
  repeated_sku: "settings.import.duplicateReason.repeated_sku",
  barcode: "settings.import.duplicateReason.barcode",
  email: "settings.import.duplicateReason.email",
  external_ref: "settings.import.duplicateReason.external_ref",
  name_phone: "settings.import.duplicateReason.name_phone",
  name: "settings.import.duplicateReason.name",
  conflict: "settings.import.duplicateReason.conflict",
  unverified: "settings.import.duplicateReason.unverified",
  multiple: "settings.import.duplicateReason.multiple",
  missing_id: "settings.import.duplicateReason.missing_id",
  vocabulary: "settings.import.duplicateReason.vocabulary",
} as const satisfies Record<ImportDuplicateReason, string>

const duplicateFieldKeys = {
  record: "settings.import.duplicateField.record",
  organization: "settings.import.duplicateField.organization",
  company: "settings.import.duplicateField.company",
  name: "settings.import.duplicateField.name",
  email: duplicateReasonKeys.email,
  phone: "settings.import.duplicateField.phone",
  ref: duplicateReasonKeys.external_ref,
  sku: duplicateReasonKeys.sku,
  barcode: duplicateReasonKeys.barcode,
  variant: "settings.import.duplicateField.variant",
  variantId: "settings.import.duplicateField.variantId",
  pack: "settings.import.duplicateField.pack",
  cut: "settings.import.duplicateField.cut",
  unit: "settings.import.duplicateField.unit",
} as const satisfies Record<ImportDuplicateField, string>

export type GuidedImportWizardProps = {
  organizationId: number
  initialSource?: ReviewedImportSource
  connectedWorkbooks?: boolean
  initialWorkbookId?: string
  initialWorkbookProposalId?: string
  onReviewSaved?: (id: string) => void
  onContinuationBlockChange?: (reason: GuidedImportContinuationBlock) => void
}

function PreparedProductPreviewButton({ organizationId, disabled, hintId, onPreview }: { organizationId: bigint; disabled: boolean; hintId: string; onPreview: (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => void }) {
  const { t } = useTranslation()
  const categoriesQuery = useProductCategories(organizationId)
  const uomsQuery = useUoms(organizationId)
  return <Button aria-describedby={hintId} type="button" variant="outline" disabled={disabled || categoriesQuery.isFetching || uomsQuery.isFetching} onClick={() => onPreview(categoriesQuery.data ?? [], uomsQuery.data ?? [])}>{t("settings.import.preparedProducts", { defaultValue: "Preview prepared product CSV" })}</Button>
}

export type GuidedImportContinuationBlock = "busy" | "unresolved" | null
export interface GuidedImportWizardHandle {
  continueFromReview(source: ReviewedImportSource, savedTaskId?: string): Promise<boolean>
}

export const GuidedImportWizard = forwardRef<GuidedImportWizardHandle, GuidedImportWizardProps>(function GuidedImportWizard(props, ref) {
  const { identity } = useErpSession()
  const companyId = useOperatingCompanyId(props.organizationId)
  const scope = useMemo(() => identity && companyId
    ? { actor: identity.replace(/^0x/, "").toLowerCase(), organizationId: props.organizationId, companyId }
    : null, [identity, props.organizationId, companyId])
  const { t } = useTranslation()
  if (!scope) return <p>{t("settings.importReview.companyRequired", { defaultValue: "Select an operating company to review source data." })}</p>
  return <ScopedGuidedImportWizard key={importRecoveryKey(scope)} {...props} ref={ref} recoveryScope={scope} />
})

const ScopedGuidedImportWizard = forwardRef<GuidedImportWizardHandle, GuidedImportWizardProps & { recoveryScope: ImportRecoveryScope }>(function ScopedGuidedImportWizard({ organizationId, initialSource, connectedWorkbooks, initialWorkbookId, initialWorkbookProposalId, onReviewSaved, onContinuationBlockChange, recoveryScope }, ref) {
  const { t } = useTranslation()
  const preparedHintId = useId()
  const duplicateHeadingId = useId()
  const workspaceProfile = useWorkspaceProfile()
  const orgId = BigInt(organizationId)
  const companyId = recoveryScope.companyId
  const companiesQuery = useCompanies(organizationId, organizationId > 0)
  const trackedImport = useTrackedCsvImport()
  const queryClient = useQueryClient()
  const initialParsed = useMemo(() => initialSource ? parseCsvText(initialSource.csv) : null, [initialSource])

  const analyze = useAnalyzeImportMapping()
  const preview = usePreviewImportMapping()
  const saveTemplate = useSaveImportMappingTemplate(orgId)
  const deleteTemplate = useDeleteImportMappingTemplate(orgId)
  const finalizeImport = useFinalizeImportAssistantJob(orgId)
  const rollbackImport = useRollbackImportJob(orgId)
  const templatesQuery = useImportMappingTemplates(orgId)
  const importJobsQuery = useImportJobs(orgId, true, companyId)

  const [wizardKey, setWizardKey] = useState(initialSource?.targetEntity ?? (initialWorkbookId ? "sale_order" : "contact"))
  const [step, setStep] = useState<WizardStep>("upload")
  const [csvText, setCsvText] = useState(initialSource?.csv ?? "")
  const [headers, setHeaders] = useState<string[]>(initialParsed?.headers ?? [])
  const [rows, setRows] = useState<string[][]>(initialParsed?.rows ?? [])
  const [sourceFileName, setSourceFileName] = useState(initialSource?.fileName ?? "")
  const [sourceFormat, setSourceFormat] = useState<"csv" | "xlsx" | "xlsm">("csv")
  const [worksheetChoices, setWorksheetChoices] = useState<(WorkbookWorksheetChoices & { file: File }) | null>(null)
  const [pendingWorkbook, setPendingWorkbook] = useState<PendingWorkbookReview | null>(null)
  const [sourceSheetName, setSourceSheetName] = useState<string | undefined>()
  const [sourceSha256, setSourceSha256] = useState<string | undefined>()
  const [csvDelimiter, setCsvDelimiter] = useState<CsvSourceDelimiter | "auto">("auto")
  const [sourceDelimiter, setSourceDelimiter] = useState<CsvSourceDelimiter>()
  const delimiterLabels = {
    auto: t("settings.import.csvDelimiterAuto", "Detect automatically"),
    comma: t("settings.import.csvDelimiterComma", "Comma"),
    semicolon: t("settings.import.csvDelimiterSemicolon", "Semicolon"),
    tab: t("settings.import.csvDelimiterTab", "Tab"),
    pipe: t("settings.import.csvDelimiterPipe", "Pipe"),
  }
  const [sourceAdmission, dispatchSourceAdmission] = useReducer(reduceImportSourceAdmission, null)
  const sourceScopeKey = importRecoveryKey(recoveryScope)
  const reviewTask = useRef<string | undefined>(undefined)
  const [reviewBatch, setReviewBatch] = useState<string>()
  const [productDigest, setProductDigest] = useState<string>()
  const scheduledExport = useRef<string | null>(null)
  const sourceAdmissionId = sourceAdmissionForScope(sourceAdmission, sourceScopeKey)
  useEffect(() => { dispatchSourceAdmission({ type: "scope", scopeKey: sourceScopeKey }) }, [sourceScopeKey])
  const [analysis, setAnalysis] = useState<ImportAnalyzeResponse | null>(null)
  const [preparedPreview, setPreparedPreview] = useState(false)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const needsChoice = hasUnresolvedImportChoices(mapping, analysis?.mapping_choices)
  const [previewResult, setPreviewResult] = useState<ImportPreviewResponse | null>(null)
  const entityOption = wizardEntityByKey(wizardKey) ?? wizardEntityByKey("contact")!
  // Saved product decisions still need a current catalog check before a write.
  const reviewedProducts = reviewBatch !== undefined && entityOption.tableName === "product"
  const duplicates = useImportDuplicateReview(orgId, companyId, entityOption, reviewBatch !== undefined && !reviewedProducts ? null : previewResult, mapping)
  const { rows: duplicateStates, revalidate: revalidateDuplicates } = duplicates
  const duplicateBlock = duplicates.vocabularyLoading
    ? t("common.loading")
    : duplicates.vocabularyUnavailable
      ? t("settings.import.vocabularyUnavailable")
      : duplicates.unavailable
        ? t("settings.import.duplicatesUnavailable")
        : duplicates.pending ? t("settings.import.duplicatesPending", { total: duplicates.pending })
          : reviewedProducts && rows.length > 0 && duplicates.skipped === rows.length
            ? t("settings.import.allProductsSkipped", { defaultValue: "All rows were skipped. There are no products to import." }) : null
  const currentDuplicates = useRef(duplicateStates)
  useLayoutEffect(() => { currentDuplicates.current = duplicateStates }, [duplicateStates])
  const [confirmImportWithErrors, setConfirmImportWithErrors] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [readingFile, setReadingFile] = useState(false)
  const readingFileRef = useRef(false)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)
  const [appliedTemplateId, setAppliedTemplateId] = useState<string | null>(null)
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [importedJobId, setImportedJobId] = useState<string | null>(null)
  const [latestReceipt, setLatestReceipt] = useState<CsvImportReceipt | null>(null)
  const [workbookChoice, setWorkbookChoice] = useState(initialWorkbookId ?? "")
  const [workbookName, setWorkbookName] = useState<string>()
  const [workbookKeyColumn, setWorkbookKeyColumn] = useState("")
  const [workbookProposal, setWorkbookProposal] = useState<WorkbookRevisionProposal | null>(null)
  const [workbookReceipt, setWorkbookReceipt] = useState<WorkbookRevisionReceipt | null>(null)
  const [workbookConsent, setWorkbookConsent] = useState(false)
  const [workbookRecovery, setWorkbookRecovery] = useState<"idle" | "loading" | "unavailable">("idle")
  const [importRequest, setImportRequest] = useState<CsvImportRequest | null>(null)
  const importRequestRef = useRef<CsvImportRequest | null>(null)
  const submitting = useRef(false)
  const [recoveryReady, setRecoveryReady] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [rollbackConfirmId, setRollbackConfirmId] = useState<string | null>(null)
  const { confirm, dialog: discardDialog } = useConfirmDialog()
  const operationBusy = !recoveryReady || !!recoveryError || busy || readingFile || workbookRecovery === "loading" || analyze.isPending || preview.isPending || saveTemplate.isPending
    || deleteTemplate.isPending || finalizeImport.isPending || rollbackImport.isPending || trackedImport.isPending
  const continuationBlock: GuidedImportContinuationBlock = operationBusy ? "busy" : importRequest && !importedJobId ? "unresolved" : null
  const currentWork = useRef({ busy: operationBusy, dirty: false, importedJobId })
  currentWork.current = { busy: operationBusy, dirty: !!worksheetChoices || !!pendingWorkbook || !!csvText.trim() || headers.length > 0 || !!sourceFileName || Object.keys(mapping).length > 0 || !!workbookProposal, importedJobId }
  const draftRevision = useRef(0)
  const mounted = useRef(false)
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useLayoutEffect(() => { draftRevision.current += 1 }, [wizardKey, csvText, headers, rows, sourceFileName, sourceFormat, sourceSheetName, sourceAdmissionId, analysis, mapping, previewResult, duplicateStates, confirmImportWithErrors, selectedTemplateId, appliedTemplateId, importRequest, importedJobId, operationBusy, workbookChoice, workbookName, workbookKeyColumn, workbookProposal, workbookConsent])
  useLayoutEffect(() => { onContinuationBlockChange?.(continuationBlock) }, [continuationBlock, onContinuationBlockChange])

  useEffect(() => {
    try {
      const retained = readImportRecovery(window.localStorage, recoveryScope)
      if (retained) {
        const parsed = parseCsvText(retained.request.csvData)
        const entity = WIZARD_IMPORT_ENTITIES.find(option => trackedImportEntity(option.tableName) === retained.request.entity)
        if (!entity) throw new Error("The retained import type is unavailable. Check its saved result before starting another import.")
        importRequestRef.current = retained.request
        setImportRequest(retained.request)
        setWizardKey(entity.wizardKey)
        setCsvText(retained.request.csvData)
        setHeaders(parsed.headers)
        setRows(parsed.rows)
        setSourceFileName(retained.request.fileName)
        dispatchSourceAdmission({ type: "source", scopeKey: importRecoveryKey(recoveryScope), id: retained.request.sourceAdmissionId })
        setStep("import")
        setStatus(t("settings.importReview.recoveredSubmission", { defaultValue: "Your previous submission is retained. Check its saved result or retry the same submission." }))
      }
      setRecoveryReady(true)
    } catch (failure) {
      setRecoveryError(failure instanceof Error ? failure.message : "Import recovery storage is unavailable. No new submission was sent.")
    }
  }, [recoveryScope, t])

  const targetEntity = entityOption.tableName
  const workbookEnabled = connectedWorkbooks === true && targetEntity === "sale_order" && !initialSource
  const isWorkbookMode = workbookEnabled && !importRequest && !!workbookChoice
  const workbookListKey = useMemo(() => [salesWorkbookQueryKey, organizationId, companyId, recoveryScope.actor] as const, [organizationId, companyId, recoveryScope.actor])
  const workbooks = useQuery({
    queryKey: workbookListKey,
    queryFn: ({ signal }) => listSaleOrderWorkbooks(companyId, signal),
    enabled: workbookEnabled && recoveryReady,
    refetchOnWindowFocus: "always",
    retry: false,
  })
  const listedWorkbooks = workbookEnabled && workbooks.isSuccess ? workbooks.data : []
  const listedWorkbook = listedWorkbooks.find(({ id }) => id === workbookChoice)
  const readExactWorkbook = workbookEnabled && recoveryReady && /^[a-f0-9]{32}$/.test(workbookChoice) &&
    !listedWorkbook && (workbooks.isSuccess || workbooks.isError)
  const exactWorkbook = useQuery({
    queryKey: [...workbookListKey, "exact", workbookChoice],
    queryFn: ({ signal }) => readSaleOrderWorkbook(companyId, workbookChoice, signal),
    enabled: readExactWorkbook,
    refetchOnWindowFocus: "always",
    retry: false,
  })
  const exactSelection = readExactWorkbook && exactWorkbook.isSuccess ? exactWorkbook.data : undefined
  const linkedWorkbook = listedWorkbook ?? exactSelection
  const workbookRowKey = linkedWorkbook?.rowKeyColumn ?? workbookProposal?.rowKeyColumn ?? workbookKeyColumn
  const workbookIssues = useMemo(() => {
    if (!isWorkbookMode || !workbookRowKey || !sourceAdmissionId) return []
    const invalid = workbookKeyIssues(headers, rows, workbookRowKey)
    if (invalid.invalidColumn) return [t("settings.import.workbook.missingKey", { column: workbookRowKey })]
    return [
      [invalid.blank, "blankKeys"] as const,
      [invalid.duplicate, "duplicateKeys"] as const,
      [invalid.tooLong, "longKeys"] as const,
    ].flatMap(([positions, code]) => positions.length ? [t(`settings.import.workbook.${code}`, {
      count: positions.length,
      rows: positions.slice(0, 10).join(", "),
    })] : [])
  }, [headers, rows, isWorkbookMode, workbookRowKey, sourceAdmissionId, t])

  useEffect(() => {
    if (!connectedWorkbooks || initialSource || !recoveryReady || importRequestRef.current) return
    let pointer
    try {
      pointer = initialWorkbookId && initialWorkbookProposalId
        ? { workbookId: initialWorkbookId, proposalId: initialWorkbookProposalId }
        : readWorkbookProposalPointer(window.localStorage, sourceScopeKey)
    }
    catch { setWorkbookRecovery("unavailable"); return }
    if (!pointer || (initialWorkbookId && pointer.workbookId !== initialWorkbookId)) return
    const controller = new AbortController()
    setWorkbookProposal(null)
    setWorkbookConsent(false)
    setWorkbookRecovery("loading")
    void readSaleOrderWorkbookProposal(companyId, pointer, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setWizardKey("sale_order")
      setWorkbookChoice(result.expectedRevision === 0 ? "new" : result.workbookId)
      setWorkbookProposal(result)
      setWorkbookRecovery("idle")
    }).catch(() => { if (!controller.signal.aborted) setWorkbookRecovery("unavailable") })
    return () => controller.abort()
  }, [companyId, connectedWorkbooks, initialSource, initialWorkbookId, initialWorkbookProposalId, recoveryReady, sourceScopeKey])
  const canLoadCustomFields = targetEntity === "sale_order" && Boolean(sourceAdmissionId)
  const customFields = useQuery({
    queryKey: ["sale-order-custom-field-definitions", organizationId, companyId, recoveryScope.actor],
    queryFn: ({ signal }) => fetchSaleOrderCustomFields(String(companyId), [], signal),
    enabled: canLoadCustomFields && (step === "map" || step === "preview"),
  })
  const customFieldOptions = canLoadCustomFields && !customFields.isFetching && !customFields.isError
    ? customFields.data?.fields
    : undefined
  const customColumns = useMemo(() => guidedCustomColumns(headers, mapping), [headers, mapping])
  const validateCustomMapping = useCallback(async () => {
    if (customColumns.length === 0) return
    if (!canLoadCustomFields)
      throw new Error(t("settings.import.customFieldSourceRequired"))
    if (new Set(customColumns.map(({ key }) => key)).size !== customColumns.length)
      throw new Error(t("settings.import.customFieldDuplicate"))
    const refreshed = await customFields.refetch()
    if (refreshed.isError || customColumns.some(({ key }) => !refreshed.data?.fields.some((field) => field.key === key)))
      throw new Error(t("settings.import.customFieldUnavailable"))
  }, [canLoadCustomFields, customColumns, customFields.refetch, t])

  const entityTemplates = templatesForEntity(
    (templatesQuery.data ?? []) as ImportMappingTemplateRow[],
    targetEntity,
  )
  const selectedTemplate = selectedTemplateRow(entityTemplates, selectedTemplateId)
  const historyState = moduleQueryState(importJobsQuery)
  const entityJobs = historyState.status === "ready"
    ? jobsForEntity(importJobsQuery.data as unknown as ImportJobRow[], trackedImportEntity(targetEntity), 5)
    : []
  const exactJobQuery = useExactImportJob(orgId, companyId, importedJobId)
  const exactJobState = moduleQueryState(exactJobQuery)
  const activeJob = exactJobState.status === "ready"
    ? exactJobQuery.data?.find(job => String(job.id ?? "") === importedJobId)
    : undefined
  const importErrorsQuery = useExactImportJobErrors(orgId, companyId, importedJobId, !!activeJob)
  const importErrorRows = importErrorsQuery.data?.pages.flatMap(page => page.data) ?? []
  const errorsState = moduleQueryState({ ...importErrorsQuery, data: importErrorRows })
  const canReviewRollback = errorsState.status === "ready" && !importErrorsQuery.hasNextPage

  const stepLabel = useMemo(() => {
    const labels: Record<WizardStep, string> = {
      upload: t("settings.import.stepUpload", "1. Upload file"),
      analyze: t("settings.import.stepAnalyze", "2. Analyze columns"),
      map: t("settings.import.stepMap", "3. Map columns"),
      preview: t("settings.import.stepPreview", "4. Preview"),
      import: t("settings.import.stepImport", "5. Import"),
    }
    return labels[step]
  }, [step, t])

  const templateSaveFormConfig = useMemo<FormConfig>(
    () => ({
      id: "guided-import-template-save",
      title: t("settings.import.saveTemplateTitle", "Save mapping template"),
      description: t(
        "settings.import.saveTemplateDescription",
        "Save the current column mapping for reuse on future imports.",
      ),
      size: "md",
      icon: "BookmarkPlus",
      submitLabel: t("settings.import.saveTemplate", "Save template"),
      cancelLabel: t("common.cancel", "Cancel"),
      sections: [
        {
          id: "template-meta",
          fields: [
            {
              type: "text",
              id: "name",
              name: "name",
              label: t("settings.import.templateName", "Template name"),
              placeholder: t("settings.import.templateNamePlaceholder", "e.g. HubSpot contacts"),
              required: true,
              width: "full",
            },
            {
              type: "text",
              id: "entity",
              name: "entity",
              label: t("settings.import.entity", "Entity"),
              defaultValue: entityOption.label,
              disabled: true,
              width: "full",
            },
          ],
        },
      ],
    }),
    [entityOption.label, t],
  )

  const resetFlow = useCallback(() => {
    if (workbookProposal) return false
    if (importRequestRef.current) {
      if (!currentWork.current.importedJobId) return false
      try { clearImportRecovery(window.localStorage, recoveryScope, importRequestRef.current.requestId) }
      catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
    }
    dispatchSourceAdmission({ type: "reset" })
    setPendingWorkbook(null)
    setWorksheetChoices(null)
    setSourceSha256(undefined)
    setWorkbookReceipt(null)
    setWorkbookConsent(false)
    setSourceDelimiter(undefined)
    setStep("upload")
    setAnalysis(null)
    setPreparedPreview(false)
    setMapping({})
    setPreviewResult(null)
    setConfirmImportWithErrors(false)
    setStatus(null)
    setError(null)
    setSelectedTemplateId(null)
    setAppliedTemplateId(null)
    setImportedJobId(null)
    setLatestReceipt(null)
    setImportRequest(null)
    if (reviewTask.current) {
      // Start over must not turn a saved task export into an untracked upload.
      setCsvText(""); setHeaders([]); setRows([]); setSourceFileName("")
    }
    setProductDigest(undefined)
    reviewTask.current = undefined
    setReviewBatch(undefined)
    scheduledExport.current = null
    importRequestRef.current = null
    setRollbackConfirmId(null)
    analyze.reset()
    preview.reset()
    return true
  }, [analyze, preview, recoveryScope, workbookProposal])

  useImperativeHandle(ref, () => ({
    async continueFromReview(source: ReviewedImportSource, savedTaskId?: string) {
      const blocked = (): GuidedImportContinuationBlock => currentWork.current.busy || readingFileRef.current
        ? "busy" : importRequestRef.current && !currentWork.current.importedJobId ? "unresolved" : null
      const explainBlock = (reason: Exclude<GuidedImportContinuationBlock, null>) => setError(reason === "busy"
        ? t("common.formSubmit.busy")
        : t("settings.importReview.resolveCurrent", { defaultValue: "Check the current import result before loading another source." }))
      const initialBlock = blocked()
      if (initialBlock) { explainBlock(initialBlock); return false }
      const option = WIZARD_IMPORT_ENTITIES.find(item => trackedImportEntity(item.tableName) === source.targetEntity)
      if (!option || !isWorkspaceImportTargetVisible(workspaceProfile, option.wizardKey)) {
        setError(t("settings.importReview.unavailableDestination"))
        return false
      }
      let parsed: ReturnType<typeof parseCsvText>
      let reviewed: ReturnType<typeof previewSubmittedReview> | undefined
      try {
        parsed = parseCsvText(source.csv)
        if (supportsSubmittedRows(source.targetEntity)) reviewed = previewSubmittedReview(source.targetEntity, parsed)
      } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
      const revision = draftRevision.current
      if (currentWork.current.dirty && !await confirm({
        title: t("common.discardChanges.title"),
        description: t("settings.importReview.replaceDraftHint", { defaultValue: "Your current file, mapping and preview will be replaced by the reviewed source." }),
        confirmLabel: t("common.discardChanges.discard"), cancelLabel: t("common.discardChanges.keep"),
      })) return false
      if (!mounted.current) return false
      const latestBlock = blocked()
      if (latestBlock) { explainBlock(latestBlock); return false }
      if (draftRevision.current !== revision) {
        setError(t("settings.importReview.draftChanged", { defaultValue: "The current import changed. Review it before loading another source." }))
        return false
      }
      // Keep this owner mounted. Only an explicitly approved, idle draft can
      // be replaced; an unresolved tracked request never loses its identity.
      if (!resetFlow()) return false
      reviewTask.current = savedTaskId
      setReviewBatch(source.reviewId)
      setWizardKey(option.wizardKey)
      if (reviewed) {
        setMapping(reviewed.mapping)
        setPreviewResult(reviewed.preview)
        setPreparedPreview(true)
        setStep("preview")
      }
      setCsvText(source.csv); setHeaders(parsed.headers); setRows(parsed.rows)
      setSourceFileName(source.fileName); setSourceFormat("csv"); setSourceSheetName(undefined)
      return true
    },
  }), [confirm, resetFlow, t, workspaceProfile])

  const onEntityChange = useCallback(
    (nextKey: string) => {
      if (importRequestRef.current || currentWork.current.busy || readingFileRef.current || workbookProposal) return
      if (!isWorkspaceImportTargetVisible(workspaceProfile, nextKey)) return
      setWizardKey(nextKey)
      resetFlow()
      setWorkbookChoice("")
      setWorkbookName(undefined)
      setWorkbookKeyColumn("")
      setCsvText("")
      setHeaders([])
      setRows([])
      setSourceFileName("")
      setSourceFormat("csv")
      setSourceSheetName(undefined)
    },
    [resetFlow, workbookProposal, workspaceProfile],
  )

  const onFile = useCallback(
    async (file: File | null, reviewedWorkbookSha256?: string, selectedWorksheet?: SelectedWorksheet) => {
      if (!file || importRequestRef.current || currentWork.current.busy || readingFileRef.current || workbookProposal) return
      readingFileRef.current = true
      setReadingFile(true)
      const templateId = selectedTemplateId
      setError(null)
      if (!reviewedWorkbookSha256 && !selectedWorksheet) resetFlow()
      if (selectedWorksheet && !reviewedWorkbookSha256) setPendingWorkbook(null)
      setSelectedTemplateId(templateId)
      try {
        const parsed = await inspectImportFile(file, {
          companyId,
          reviewSalesWorkbook: targetEntity === "sale_order",
          reviewedWorkbookSha256,
          selectedWorksheet,
          csvDelimiter: csvDelimiter === "auto" ? undefined : csvDelimiter,
        })
        if (!mounted.current || importRequestRef.current) return
        if ("worksheetNames" in parsed || (parsed.workbookReview && !parsed.sourceAdmissionId)) {
          setCsvText("")
          setHeaders([])
          setRows([])
          setSourceFileName("")
          setSourceSheetName(undefined)
          if ("worksheetNames" in parsed) {
            setWorksheetChoices({ file, ...parsed })
          } else if (parsed.workbookReview) {
            setPendingWorkbook({ file, parsed, review: parsed.workbookReview, selectedWorksheet })
          }
          return
        }
        assertCsvSafeForAi(parsed.headers, parsed.rows)
        setPendingWorkbook(null)
        setWorksheetChoices(null)
        setSourceSha256(parsed.sourceSha256)
        setCsvText(parsed.csvText)
        setHeaders(parsed.headers)
        setRows(parsed.rows)
        setSourceFileName(file.name)
        setSourceFormat(parsed.format)
        setSourceSheetName(parsed.sheetName)
        setSourceDelimiter(parsed.sourceDelimiter)
        dispatchSourceAdmission({ type: "source", scopeKey: sourceScopeKey, id: parsed.sourceAdmissionId })
        setStep("upload")
      } catch (e) {
        if (importRequestRef.current) return
        setError(e instanceof Error ? e.message : String(e))
        setCsvText("")
        setHeaders([])
        setRows([])
        setSourceFileName("")
        setSourceSheetName(undefined)
      } finally { readingFileRef.current = false; if (mounted.current) setReadingFile(false) }
    },
    [resetFlow, selectedTemplateId, sourceScopeKey, companyId, csvDelimiter, targetEntity, workbookProposal],
  )

  const applyTemplateMapping = useCallback(
    (templateId: string | null) => {
      if (!templateId || !analysis || preparedPreview) return
      const template = selectedTemplateRow(entityTemplates, templateId)
      if (!importMappingTemplateMatchesHeaders(template, headers)) {
        setAppliedTemplateId(null)
        setStatus(t("settings.import.templateLayoutChanged", "The columns differ from the saved template. Review the mapping for this file."))
        return
      }
      const prior = priorMappingsFromTemplate(template)
      if (!prior) return
      const compatible = nativePriceMapping(analysis.target_entity, filterMappingForHeaders(prior, headers))
      setMapping(reviewImportMapping(compatible, analysis.mapping_choices))
      setAppliedTemplateId(templateId)
      setPreviewResult(null)
      setConfirmImportWithErrors(false)
      setStep("map")
      setStatus(
        t("settings.import.templateApplied", "Applied {{count}} saved column mappings.", {
          count: Object.keys(compatible).length,
        }),
      )
    },
    [analysis, entityTemplates, headers, preparedPreview, t],
  )

  const runAnalyze = useCallback(async () => {
    if (!csvText.trim()) return
    setError(null)
    setStatus(null)
    setPreviewResult(null)
    setPreparedPreview(false)
    setStep("analyze")
    try {
      const templateMatches = importMappingTemplateMatchesHeaders(selectedTemplate, headers)
      const priorMappings = nativePriceMapping(targetEntity, filterMappingForHeaders(
        templateMatches ? priorMappingsFromTemplate(selectedTemplate) ?? {} : {},
        headers,
      ))
      const result = guidedPriceAnalysis(await analyze.mutateAsync({
        targetEntity,
        headers,
        sampleRows: rows.slice(0, 50),
        csvText,
        ...(Object.keys(priorMappings).length > 0 ? { priorMappings: gatewayPriceMapping(targetEntity, standardImportMapping(priorMappings)) } : {}),
      }))
      setAnalysis(result)
      setAppliedTemplateId(Object.keys(priorMappings).length > 0 ? selectedTemplateId : null)
      setMapping(Object.keys(priorMappings).length > 0
        ? reviewImportMapping(priorMappings, result.mapping_choices)
        : mappingRecordFromAnalysis(result))
      setStep("map")
      phCapture("ai_import_analyzed", {
        entity: targetEntity,
        mapped_columns: result.mappings.length,
      })
      setStatus(selectedTemplate && !templateMatches
        ? t("settings.import.templateLayoutChanged", "The columns differ from the saved template. Review the mapping for this file.")
        : t("settings.import.analyzed", "Column mapping suggested — review and continue."))
    } catch (e) {
      setStep("upload")
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [analyze, csvText, headers, rows, selectedTemplate, selectedTemplateId, targetEntity, t])

  const runPreparedPreview = async (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => {
    if (currentWork.current.busy || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedProducts({ csv: csvText, organizationId, categories, uoms })
      if (reviewTask.current && reviewBatch && !result.preview.validation_errors.length) {
        const currencyId = companiesQuery.data?.find(company => String(company.id) === String(companyId))?.currencyId
        const digest = await productPreviewDigest({
          taskId: reviewTask.current, batchId: reviewBatch, companyId, currencyId: String(currencyId ?? ""),
          fileName: sourceFileName, csv: csvText, mapping: result.mapping,
        })
        if (!mounted.current) return
        setProductDigest(digest)
      }
      setAnalysis(result.analysis); setMapping(result.mapping); setPreviewResult(result.preview)
      setAppliedTemplateId(null); setPreparedPreview(true)
      setStep("preview")
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const runPreparedLocationPreview = () => {
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedLocations(csvText)
      setAnalysis(result.analysis); setMapping(result.mapping); setPreviewResult(result.preview)
      setAppliedTemplateId(null); setPreparedPreview(true)
      setStep("preview")
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const runPreparedContactPreview = () => {
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedContacts({ csv: csvText, companyId })
      const parsed = parseCsvText(result.csv)
      setCsvText(result.csv); setHeaders(parsed.headers); setRows(parsed.rows)
      setAnalysis(result.analysis); setMapping(result.mapping); setPreviewResult(result.preview)
      setAppliedTemplateId(null); setPreparedPreview(true)
      setStep("preview")
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const runPreview = useCallback(async () => {
    if (!analysis || needsChoice || currentWork.current.busy || !csvText.trim() || Object.keys(mapping).length === 0) return
    setError(null)
    setStatus(null)
    setConfirmImportWithErrors(false)
    setBusy(true)
    try {
      await validateCustomMapping()
      const standard = standardImportMapping(mapping)
      const customIndexes = new Set(customColumns.map(({ index }) => index))
      const result = await previewAllImportRows(
        {
          targetEntity,
          headers: headers.filter((_, index) => !customIndexes.has(index)),
          rows: rows.map((row) => row.filter((_, index) => !customIndexes.has(index))),
          mapping: standard,
        },
        (batch) => preview.mutateAsync(batch),
      )
      if (result.mapping_choices?.length) {
        setAnalysis({ ...analysis, mapping_choices: result.mapping_choices })
        setMapping(reviewImportMapping(mapping, result.mapping_choices))
        setPreviewResult(null)
        setStep("map")
        return
      }
      setPreviewResult(result)
      setStep("preview")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [analysis, csvText, customColumns, headers, mapping, needsChoice, preview, rows, targetEntity, validateCustomMapping])

  const reviewWorkbook = async () => {
    if (!isWorkbookMode || (workbookChoice === "new" && needsChoice) || (workbookChoice !== "new" && !linkedWorkbook) ||
        !sourceAdmissionId || !sourceSha256 || !workbookRowKey || workbookIssues.length > 0 ||
        workbookProposal || currentWork.current.busy || submitting.current) return
    const name = (workbookName?.trim() || sourceFileName).slice(0, 120)
    const workbookMapping = linkedWorkbook?.mapping ?? Object.fromEntries(
      Object.entries(mapping).filter(([, key]) => key !== "__skip__" && key !== "metadata" && !key.startsWith("metadata.extra.")),
    )
    if (!Object.values(workbookMapping).includes("partner_id")) {
      setError(t("settings.import.workbook.partnerRequired"))
      return
    }
    submitting.current = true
    setBusy(true); setError(null); setStatus(null); setWorkbookConsent(false)
    try {
      if (readWorkbookProposalPointer(window.localStorage, sourceScopeKey)) {
        throw new Error(t("settings.import.workbook.pendingProposal"))
      }
      if (!linkedWorkbook) await validateCustomMapping()
      const proposal = await previewSaleOrderWorkbook({
        companyId, sourceAdmissionId, fileName: sourceFileName, rowKeyColumn: workbookRowKey, mapping: workbookMapping,
        ...(linkedWorkbook
          ? { workbookId: linkedWorkbook.id, expectedRevision: linkedWorkbook.revision }
          : { name, expectedRevision: 0 }),
      })
      if (!mounted.current) return
      if (proposal.sourceSha256 !== sourceSha256)
        throw new Error(t("settings.import.workbook.sourceChanged"))
      retainWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      setWorkbookProposal(proposal)
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const submitWorkbook = async (reviewedWorkbookSha256?: string) => {
    if (!workbookProposal || !workbookConsent || workbookProposal.rows.some(({ state }) => state === "conflict") ||
        currentWork.current.busy || submitting.current) return
    const proposal = workbookProposal
    submitting.current = true
    setBusy(true); setError(null)
    try {
      // A linked proposal already has a durable recovery URL and may be open beside a different local draft.
      if (initialWorkbookId !== proposal.workbookId || initialWorkbookProposalId !== proposal.proposalId) {
        retainWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      }
      const result = await applySaleOrderWorkbook(companyId, proposal, reviewedWorkbookSha256)
      if (!mounted.current) return
      clearWorkbookProposalPointer(window.localStorage, sourceScopeKey, proposal)
      setWorkbookReceipt(result)
      setWorkbookChoice(result.workbookId)
      setWorkbookKeyColumn(proposal.rowKeyColumn ?? workbookRowKey)
      setWorkbookProposal(null)
      setWorkbookConsent(false)
      clearWorkbookProposalLocation()
      setStatus(t("settings.import.workbook.applied", { revision: result.revision, count: result.rows.length }))
      await queryClient.invalidateQueries({ predicate: ({ queryKey }) =>
        (queryKey[0] === salesWorkbookQueryKey || queryKey[0] === "sale-orders" || queryKey[0] === "sale-order-custom-fields" || queryKey[0] === "import-jobs") &&
        String(queryKey[1]) === String(organizationId) })
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const discardWorkbookProposal = () => {
    if (currentWork.current.busy || submitting.current) return
    try {
      clearWorkbookProposalPointer(window.localStorage, sourceScopeKey, workbookProposal ?? undefined)
      clearWorkbookProposalLocation()
      setWorkbookProposal(null); setWorkbookConsent(false); setWorkbookRecovery("idle"); setError(null)
      void workbooks.refetch()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const previewErrors = useMemo(
    () => (previewResult?.validation_errors ?? []).filter((item) => item.severity === "error"),
    [previewResult],
  )
  const previewNeedsCorrection = previewErrors.some((error) => error.requires_correction)
  const correctionMessage = t("settings.import.correctionRequired", {
    defaultValue: "Correct the number formats or column mappings before importing. You can save the source for review.",
  })
  const previewWarnings = previewResult?.warnings.length ?? 0
  const saveForReview = async () => {
    if (!companyId || !previewResult || currentWork.current.busy || submitting.current || !mounted.current) return
    submitting.current = true
    setBusy(true); setError(null)
    try {
      const dataset = await reviewDatasetFromCsv({ companyId, title: sourceFileName || entityOption.label, targetEntity: trackedImportEntity(targetEntity), fileName: sourceFileName || "source.csv", csv: csvText, headers, rows, mapping, requiredFields: analysis?.mappings.filter(item => item.required).map(item => item.target_field) ?? [], issues: previewResult.validation_errors })
      if (!mounted.current) return
      const response = await apiFetch("/api/import-reviews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ companyId, dataset }) })
      const result = await response.json()
      if (!mounted.current) return
      if (!response.ok || typeof result.id !== "string") throw new Error(result.error ?? "Source review could not be saved.")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["import-reviews", organizationId, companyId] }),
        resetHistoryQueries(queryClient, { organizationId, companyId, actorIdentity: recoveryScope.actor }),
      ])
      if (!mounted.current) return
      onReviewSaved?.(result.id)
      resetFlow(); setCsvText(""); setHeaders([]); setRows([]); setSourceFileName("")
      setStatus(t("settings.importReview.saved", { defaultValue: "Saved as a source draft. Review the uncertain rows below." }))
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }
  const mappedColumnCount = Object.values(mapping).filter((value) => value !== "__skip__").length

  const runImport = useCallback(async (lookupOnly = false) => {
    if (submitting.current || currentWork.current.busy || !mounted.current) return
    if (isWorkbookMode) return
    if (!csvText.trim()) return
    if (!companyId) { setError(t("settings.importReview.companyRequired", { defaultValue: "Select an operating company to review source data." })); return }
    if (!importRequestRef.current && (!previewResult || previewResult.rows.length !== rows.length)) {
      setError(
        t(
          "settings.import.fullPreviewRequired",
          "Every source row must pass preview before import. Run preview again.",
        ),
      )
      return
    }
    if (!importRequestRef.current && duplicateBlock) {
      setError(duplicateBlock)
      return
    }
    if (!importRequestRef.current && previewNeedsCorrection) {
      setError(correctionMessage)
      return
    }
    if (!importRequestRef.current && previewErrors.length > 0 && (preparedPreview || !confirmImportWithErrors)) {
      setError(
        t(
          "settings.import.confirmErrorsRequired",
          "Preview has validation errors. Confirm override to import anyway.",
        ),
      )
      return
    }

    setError(null)
    setStatus(null)
    setBusy(true)
    submitting.current = true
    try {
      if (!importRequestRef.current) {
        await validateCustomMapping()
        const current = () => mounted.current && currentDuplicates.current === duplicateStates
        if (!current() || !(await revalidateDuplicates()) || !current()) {
          throw new Error(t("settings.import.duplicatesChanged"))
        }
      }
      const skipRows = new Set(
        duplicateStates.filter((item) => item.action === "skip").map((item) => item.rowIndex),
      )
      const importCsv = importRequestRef.current?.csvData ?? buildGuidedImportCsv(headers, rows, mapping, skipRows, reviewTask.current, targetEntity)

      const request = importRequestRef.current ?? guidedImportRequest({ organizationId: orgId, companyId, entity: targetEntity, csv: importCsv, fileName: sourceFileName || "source.csv", sourceAdmissionId, reviewTaskId: reviewTask.current, companies: companiesQuery.data ?? [] })
      const taskId = reviewTask.current
      const batchId = reviewBatch
      const entity = request.entity
      if (!lookupOnly && !importRequestRef.current && taskId && batchId
        && supportsSavedNativeImport(entity)) {
        if (scheduledExport.current !== request.csvData) {
          await startDurableImportRun(taskId, {
            companyId,
            adapter: "tracked_master_data",
            config: { entity, csvData: request.csvData, fileName: request.fileName, currencyId: request.currencyId },
            rows: approvedMasterDataRows(request.csvData, batchId),
          }, entity === "product" && productDigest && preparedPreview && !previewErrors.length ? {
            digest: productDigest, csv: csvText, mapping, duplicates: duplicateStates,
            current: () => mounted.current && reviewTask.current === taskId && currentDuplicates.current === duplicateStates,
          } : undefined)
          scheduledExport.current = request.csvData
        }
        await queryClient.invalidateQueries({ queryKey: ["durable-import-runs"] })
        if (mounted.current) setStatus(t("settings.importOperator.serverRunning", { defaultValue: "The import is running. Check its saved result later." }))
        return
      }
      const retain = () => retainImportRequest(window.localStorage, recoveryScope, request)
      if (navigator.locks) await navigator.locks.request(importRecoveryKey(recoveryScope), retain)
      else retain()
      if (!mounted.current) return
      importRequestRef.current = request
      setImportRequest(request)
      setStep("import")
      const importJson = lookupOnly ? await fetchCsvImportReceipt(request, apiFetch, true) : await trackedImport.mutateAsync(request)
      if (!mounted.current) return
      await queryClient.invalidateQueries({ predicate: query => csvImportInvalidatesQuery(query.queryKey, request) })
      if (!mounted.current) return
      if (importJson.status === "pending") {
        setStatus(t("settings.importReview.importPending", { defaultValue: "The import is running. Check its result before starting another submission." }))
        return
      }
      const jobId = importJson.jobId
      setImportedJobId(jobId)
      setLatestReceipt(importJson)
      setStep("import")
      setStatus(
        importJson.status === "success" || importJson.status === "partial"
          ? t("settings.importReview.receiptSummary", { defaultValue: "Imported {{count}} rows. {{errors}} rows need correction.", count: importJson.rowsImported, errors: importJson.errorRows })
          : t("settings.importReview.receiptStatus", { defaultValue: "Import status: {{status}}.", status: importJson.status }),
      )

      if (!["success", "partial"].includes(importJson.status)) { await importJobsQuery.refetch(); return }
      try {
        // A recovered submission retains exact bytes and the native job/row
        // evidence; do not replace reconciliation metadata with an empty preview.
        if (previewResult) {
        await finalizeImport.mutateAsync({
          jobId: BigInt(jobId),
          templateId: appliedTemplateId ? BigInt(appliedTemplateId) : null,
          metadata: {
            source_file_name: sourceFileName,
            source_format: sourceFormat,
            source_sheet_name: sourceSheetName ?? null,
            source_admission_id: request.sourceAdmissionId ?? null,
            source_relation: request.sourceAdmissionId ? "user_prepared_derivative" : "direct_csv",
            source_rows: rows.length,
            previewed_rows: previewResult?.rows.length ?? 0,
            preview_errors: previewErrors.length,
            preview_warnings: previewResult?.warnings.length ?? 0,
            duplicates_skipped: skipRows.size,
            mapping,
          },
        })
        }
      } catch (finalizeError) {
        if (!mounted.current) return
        setError(
          t(
            "settings.import.reconciliationMetadataFailed",
            "The import completed, but its reconciliation details could not be attached: {{message}}",
            {
              message:
                finalizeError instanceof Error ? finalizeError.message : String(finalizeError),
            },
          ),
        )
      }
      if (!mounted.current) return
      await Promise.all([importJobsQuery.refetch(), importErrorsQuery.refetch()])
      if (!mounted.current) return

      phCapture("ai_import_completed", {
        entity: targetEntity,
        rows_imported: importJson.rowsImported ?? 0,
        ai_mapped: true,
        duplicates_skipped: skipRows.size,
        template_id: appliedTemplateId,
      })
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }, [
    appliedTemplateId,
    companiesQuery.data,
    companyId,
    confirmImportWithErrors,
    correctionMessage,
    csvText,
    duplicateBlock,
    duplicateStates,
    revalidateDuplicates,
    finalizeImport,
    headers,
    importErrorsQuery,
    importJobsQuery,
    isWorkbookMode,
    mapping,
    orgId,
    queryClient,
    recoveryScope,
    previewResult,
    previewErrors.length,
    previewNeedsCorrection,
    preparedPreview,
    productDigest,
    reviewBatch,
    rows,
    sourceFileName,
    sourceFormat,
    sourceSheetName,
    sourceAdmissionId,
    targetEntity,
    trackedImport,
    t,
    validateCustomMapping,
  ])

  const handleSaveTemplate = useCallback(
    async (data: Record<string, unknown>) => {
      if (needsChoice) throw new Error(t("common.importAssistant.mappingChoice.required"))
      const name = String(data.name ?? "").trim()
      if (!name) throw new Error(t("settings.import.templateNameRequired", "Template name is required"))
      await saveTemplate.mutateAsync({
        name,
        tableName: targetEntity,
        mapping,
        headers,
        templateId: selectedTemplateId != null ? BigInt(selectedTemplateId) : null,
      })
      setSaveTemplateOpen(false)
      setStatus(t("settings.import.templateSaved", "Mapping template saved."))
    },
    [headers, mapping, needsChoice, saveTemplate, selectedTemplateId, targetEntity, t],
  )

  const handleDeleteTemplate = useCallback(async () => {
    if (!selectedTemplateId || deleteTemplate.isPending) return
    try {
      await deleteTemplate.mutateAsync(BigInt(selectedTemplateId))
    } catch {
      return
    }
    setSelectedTemplateId(null)
    setAppliedTemplateId(null)
    setDeleteConfirmOpen(false)
    setStatus(t("settings.import.templateDeleted", "Mapping template deleted."))
  }, [deleteTemplate, selectedTemplateId, t])

  const handleRollback = useCallback(async () => {
    if (!activeJob?.id || !canReviewRollback || !canRollbackImportJob(activeJob)) return
    const jobId = String(activeJob.id)
    if (rollbackConfirmId !== jobId) {
      setRollbackConfirmId(jobId)
      return
    }
    setError(null)
    try {
      setRollbackConfirmId(null)
      await rollbackReviewedImport(activeJob, exactJobQuery.refetch, rollbackImport.mutateAsync, () => mounted.current)
      setStatus(t("settings.import.rollbackComplete", "Import rolled back."))
      await Promise.all([importJobsQuery.refetch(), importErrorsQuery.refetch()])
    } catch (rollbackError) {
      setError(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
    }
  }, [activeJob, canReviewRollback, exactJobQuery, importErrorsQuery, importJobsQuery, rollbackConfirmId, rollbackImport, t])

  const showPreparedProduct = step === "upload" && targetEntity === "product" && Boolean(csvText.trim())
  const savedWorkbook = workbookReceipt ?? linkedWorkbook
  const approvedWorkbookSource = savedWorkbook
    ? workbookSourceHref(companyId, "workbookId" in savedWorkbook ? savedWorkbook.workbookId : savedWorkbook.id, savedWorkbook.revision, savedWorkbook.sourceSha256)
    : undefined

  return (
    <div className="rounded-(--panel-radius) border p-(--panel-padding) space-y-(--section-gap)" data-testid="guided-import-wizard">
      <div>
        <h3 className="text-sm font-medium">{t("settings.import.title", "Guided data import")}</h3>
        <p className="text-xs text-muted-foreground">{stepLabel}</p>
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">{t("settings.import.entity", "Entity")}</span>
          <Select value={wizardKey} onValueChange={onEntityChange} disabled={operationBusy || !!importRequest || !!workbookProposal}>
            <SelectTrigger className="min-w-[200px]" data-testid="guided-import-entity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {IMPORT_ENTITY_GROUPS.map((group) => {
                const options = wizardEntitiesForGroup(group.key).filter((option) =>
                  isWorkspaceImportTargetVisible(workspaceProfile, option.wizardKey),
                )
                if (options.length === 0) return null
                return (
                  <SelectGroup key={group.key}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {options.map((opt: ImportEntityOption) => (
                      <SelectItem key={opt.wizardKey} value={opt.wizardKey}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )
              })}
            </SelectContent>
          </Select>
        </label>

        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">
            {t("settings.import.savedTemplate", "Saved template")}
          </span>
          <Select
            value={selectedTemplateId ?? NO_TEMPLATE}
            disabled={operationBusy || !!importRequest || preparedPreview || !!workbookProposal || (isWorkbookMode && workbookChoice !== "new")}
            onValueChange={(value) => {
              const next = value === NO_TEMPLATE ? null : value
              setSelectedTemplateId(next)
              applyTemplateMapping(next)
            }}
          >
            <SelectTrigger className="min-w-[200px]" data-testid="guided-import-template">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEMPLATE}>{t("settings.import.noTemplate", "— None —")}</SelectItem>
              {entityTemplates.map((row) => (
                <SelectItem key={String(row.id)} value={String(row.id)}>
                  {row.name} ({row.useCount ?? row.use_count ?? 0})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <div className="text-sm space-y-1">
          <span id="guided-import-delimiter-label" className="block text-muted-foreground">
            {t("settings.import.csvDelimiter", "Delimiter for next CSV")}
          </span>
          <Select
            value={csvDelimiter}
            disabled={operationBusy || !!importRequest || !!workbookProposal}
            onValueChange={(value) => setCsvDelimiter(value as CsvSourceDelimiter | "auto")}
          >
            <SelectTrigger aria-labelledby="guided-import-delimiter-label">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(delimiterLabels).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <FileUploadField
          disabled={operationBusy || !!importRequest || !!workbookProposal}
          accept={targetEntity === "sale_order" ? ".csv,.xlsx,.xlsm" : ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
          chooseLabel={t("settings.import.file", "CSV or Excel file")}
          onSelect={(files) => void onFile(files[0] ?? null)}
          data-testid="guided-import-file"
        />
      </div>

      {worksheetChoices && (
        <label className="block space-y-1 text-sm">
          <span>{t("settings.import.formulaReview.chooseSheet", { file: worksheetChoices.file.name })}</span>
          <select
            className="block rounded border bg-background p-2"
            value={pendingWorkbook?.selectedWorksheet?.index ?? ""}
            disabled={operationBusy}
            onChange={(event) => {
              const index = Number(event.currentTarget.value)
              const name = worksheetChoices.worksheetNames[index]
              if (name) void onFile(worksheetChoices.file, undefined, { index, name, sourceSha256: worksheetChoices.sourceSha256 })
            }}
          >
            <option value="" disabled>{t("settings.import.formulaReview.sheetPlaceholder")}</option>
            {worksheetChoices.worksheetNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
          </select>
        </label>
      )}
      {pendingWorkbook && (
        <SalesWorkbookFormulaReview
          key={pendingWorkbook.review.sha256}
          pending={pendingWorkbook}
          busy={operationBusy}
          confirm={() => void onFile(pendingWorkbook.file, pendingWorkbook.review.sha256, pendingWorkbook.selectedWorksheet)}
        />
      )}

      {connectedWorkbooks && workbookRecovery === "unavailable" ? (
        <div className="space-y-2 rounded-(--control-radius) border p-3 text-sm">
          <p role="status">{t("settings.import.workbook.recoveryUnavailable")}</p>
          <Button type="button" size="sm" variant="outline" disabled={operationBusy} onClick={discardWorkbookProposal}>
            {t("settings.import.workbook.reviewAgain")}
          </Button>
        </div>
      ) : null}
      {workbookEnabled && !importRequest ? (
        <div className="space-y-3">
          <GuidedWorkbookConnection
            workbooks={exactSelection ? [exactSelection, ...listedWorkbooks] : listedWorkbooks}
            choice={workbookChoice}
            setChoice={(choice) => {
              setWorkbookChoice(choice)
              setWorkbookReceipt(null)
              setError(null)
              setStatus(null)
            }}
            loading={workbooks.isFetching || (readExactWorkbook && exactWorkbook.isFetching)}
            unavailable={workbooks.isError || (readExactWorkbook && exactWorkbook.isError)}
            disabled={operationBusy || !!workbookProposal}
            refresh={() => {
              void workbooks.refetch()
              if (readExactWorkbook) void exactWorkbook.refetch()
            }}
          />
          {workbookChoice === "new" && headers.length > 0 && !workbookProposal ? (
            <GuidedWorkbookKey
              name={workbookName ?? sourceFileName}
              setName={setWorkbookName}
              rowKey={workbookKeyColumn}
              setRowKey={setWorkbookKeyColumn}
              headers={headers}
              disabled={operationBusy}
              issues={workbookIssues}
            />
          ) : null}
          {linkedWorkbook && !workbookProposal ? (
            <section className="space-y-2 rounded-(--control-radius) border p-3 text-sm" aria-label={t("settings.import.workbook.connection")}>
              <p>{t("settings.import.workbook.usingKey", { column: linkedWorkbook.rowKeyColumn })}</p>
              {workbookIssues.length ? (
                <ul className="list-disc space-y-1 pl-4 text-destructive">{workbookIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
              ) : null}
              {!operationBusy ? <WorkbookRemoteSource companyId={String(companyId)} workbookId={linkedWorkbook.id} onPulled={(file) => void onFile(file)} /> : null}
            </section>
          ) : null}
          {workbookProposal ? (
            <GuidedWorkbookRevision key={workbookProposal.proposalId} scope={sourceScopeKey} preview={workbookProposal} consent={workbookConsent} setConsent={setWorkbookConsent}
              apply={(digest) => void submitWorkbook(digest)} reset={discardWorkbookProposal} busy={operationBusy} />
          ) : null}
          {savedWorkbook?.fileName && workbookRowKey && !workbookProposal ? (
            <section className="space-y-2">
              <a className="text-sm text-primary underline-offset-4 hover:underline" href={approvedWorkbookSource}>
                {t("settings.import.workbook.downloadSource")}
              </a>
              {workbookReceipt?.jobId ? (
                <Link className="ml-3 text-sm text-primary underline-offset-4 hover:underline" href={`/settings/import-jobs/${workbookReceipt.jobId}?companyId=${companyId}`}>
                  {t("settings.import.workbook.openReceipt")}
                </Link>
              ) : null}
              <WorkbookWritebackPanel
                key={savedWorkbook.sourceSha256}
                companyId={String(companyId)}
                approvedSourcePath={approvedWorkbookSource}
                sourceFileName={savedWorkbook.fileName}
                expectedSourceSha256={savedWorkbook.sourceSha256}
                sheetName={savedWorkbook.sheetName ?? undefined}
                delimiter={savedWorkbook.sourceSha256 === sourceSha256 ? sourceDelimiter : undefined}
                matchHeader={workbookRowKey}
                records={savedWorkbook.rows.filter(({ status }) => status !== "missing").map(({ rowKey, orderId }) => ({ key: rowKey, recordId: orderId }))}
              />
            </section>
          ) : null}
        </div>
      ) : null}

      {sourceFileName ? (
        <div className="rounded border bg-muted/30 p-3 text-sm" data-testid="guided-import-source-summary">
          <FileIdentity fileName={sourceFileName} />
          <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">
            {sourceFormat.toUpperCase()}
            {sourceDelimiter ? ` · ${delimiterLabels[sourceDelimiter]}` : ""}
            {sourceSheetName ? ` · ${sourceSheetName}` : ""} · {rows.length}{" "}
            {t("settings.import.dataRows", "data rows")}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {targetEntity === "sale_order" ? t("settings.import.formulaReview.fileHint") : t(
            "settings.import.fileHint",
            "Use CSV or .xlsx. For older .xls workbooks, save a copy as .xlsx first.",
          )}
        </p>
      )}

      {selectedTemplateId ? (
        <div className="flex gap-2">
          <AlertDialog
            open={deleteConfirmOpen}
            onOpenChange={(open) => {
              if (deleteTemplate.isPending) return
              if (open) deleteTemplate.reset()
              setDeleteConfirmOpen(open)
            }}
          >
            <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" disabled={operationBusy} />}>
              {t("settings.import.deleteTemplate", "Delete template")}
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("settings.import.deleteTemplateConfirm", "Delete this mapping template?")}</AlertDialogTitle>
                <AlertDialogDescription>{t("settings.import.deleteTemplateHint", "This cannot be undone.")}</AlertDialogDescription>
              </AlertDialogHeader>
              {deleteTemplate.error ? <p role="alert" className="text-sm text-destructive">{deleteTemplate.error.message}</p> : null}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deleteTemplate.isPending}>{t("common.cancel", "Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  variant="destructive"
                  disabled={deleteTemplate.isPending}
                  onClick={() => void handleDeleteTemplate()}
                >
                  {t("settings.import.deleteTemplate", "Delete template")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      ) : null}

      {step === "map" && analysis ? (
        <div data-testid="guided-import-mapping">
          <div className="mb-3 grid gap-2 text-sm sm:grid-cols-3">
            <div className="rounded border p-2">
              <span className="text-muted-foreground">
                {t("settings.import.sourceColumns", "Source columns")}: {headers.length}
              </span>
            </div>
            <div className="rounded border p-2">
              <span className="text-muted-foreground">
                {t("settings.import.mappedColumns", "Mapped columns")}: {mappedColumnCount}
              </span>
            </div>
            <div className="rounded border p-2">
              <span className="text-muted-foreground">
                {t("settings.import.unmappedRequired", "Unmapped target fields")}: {analysis.unmapped_target_fields.length}
              </span>
            </div>
          </div>
          <ImportMappingTable
            headers={headers}
            analysis={analysis}
            mapping={mapping}
            onMappingChange={setMapping}
            customFieldOptions={customFieldOptions}
            disabled={operationBusy || !!workbookProposal || (isWorkbookMode && workbookChoice !== "new")}
            skipLabel={canLoadCustomFields ? t("settings.import.keepWithSource") : undefined}
          />
          {canLoadCustomFields && customFields.isError ? <p role="status" className="text-sm text-muted-foreground">{t("settings.import.customFieldUnavailable")}</p> : null}
          {canLoadCustomFields && customFieldOptions?.length === 0 ? <p className="text-sm text-muted-foreground">{t("settings.import.customFieldSetup")}</p> : null}
          <div className="mt-3 flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSaveTemplateOpen(true)}
              disabled={operationBusy || needsChoice || Object.keys(mapping).length === 0}
            >
              {t("settings.import.saveTemplate", "Save template")}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "preview" && previewResult ? (
        <div className="space-y-(--section-gap)" data-testid="guided-import-preview">
          <div className="rounded-(--control-radius) border p-3" data-testid="guided-import-reconciliation">
            <p className="mb-2 text-sm font-medium">
              {t("settings.import.reconciliation", "Pre-import reconciliation")}
            </p>
            {productDigest && <p className="mb-2 break-all text-xs text-muted-foreground">
              {t("settings.import.productReviewHash", { defaultValue: "Reviewed file and mapping · SHA-256 {{hash}}", hash: productDigest })}
            </p>}
            <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
              <div><span className="text-muted-foreground">{t("settings.import.sourceRows", "Source rows")}:</span> {rows.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewRows", "Previewed")}:</span> {previewResult.rows.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewErrors", "Errors")}:</span> {previewErrors.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewWarnings", "Warnings")}:</span> {previewWarnings}</div>
              <div><span className="text-muted-foreground">{t("settings.import.rowsToImport", "Rows to import")}:</span> {duplicateBlock ? "—" : Math.max(0, rows.length - duplicates.skipped)}</div>
            </div>
          </div>
          <ImportPreviewGrid preview={{ ...previewResult, rows: previewResult.rows.slice(0, 25) }} />
          {customColumns.length > 0 ? (
            <section className="space-y-2" data-testid="guided-import-custom-fields-preview">
              <h4 className="text-sm font-medium">{t("settings.import.customFieldValues")}</h4>
              <p className="text-sm text-muted-foreground">{t("settings.import.customFieldValuesHint")}</p>
              <div className="max-w-full overflow-x-auto rounded border">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th scope="col" className="p-2">{t("settings.import.row")}</th>
                      {customColumns.map(({ header, key }) => (
                        <th key={header} scope="col" className="p-2">
                          {customFieldOptions?.find((field) => field.key === key)?.label ?? key}
                          <span className="block font-normal text-muted-foreground">{header}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 25).map((row, index) => (
                      <tr key={index} className="border-b">
                        <th scope="row" className="p-2 font-normal">{index + 1}</th>
                        {customColumns.map(({ header, index: column }) => (
                          <td key={header} className="max-w-72 whitespace-pre-wrap p-2 [overflow-wrap:anywhere]">{row[column]}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
          {previewResult.rows.length > 25 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "settings.import.previewDisplayLimit",
                "All {{count}} rows were validated; the table shows the first 25.",
                { count: previewResult.rows.length },
              )}
            </p>
          ) : null}
          {duplicateBlock && (
            <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
              {duplicateBlock}
              {(duplicates.unavailable || duplicates.vocabularyUnavailable) && (
                <Button type="button" size="sm" variant="outline" disabled={operationBusy} onClick={() => void duplicates.retry()}>
                  {t("settings.import.duplicatesRetry")}
                </Button>
              )}
            </div>
          )}
          {duplicateStates.length > 0 ? (
            <div className="space-y-2" data-testid="guided-import-duplicates">
              <p id={duplicateHeadingId} className="text-sm font-medium text-amber-700">
                {t("settings.import.duplicatesFound", "Possible duplicates ({{count}})", {
                  count: duplicateStates.length,
                })}
              </p>
              <div role="region" aria-labelledby={duplicateHeadingId} tabIndex={0} className="min-w-0 overflow-x-auto rounded border text-xs focus-visible:outline-2 focus-visible:outline-ring">
                <table className="w-full">
                  <thead>
                    <tr className="border-b bg-muted/50 text-left">
                      <th className="p-2 text-right">{t("settings.import.row", "Row")}</th>
                      <th className="p-2">{t("settings.import.matchReason", "Match")}</th>
                      <th className="whitespace-nowrap p-2">{t("settings.import.existingId", "Existing ID")}</th>
                      <th className="p-2">{t("settings.import.action", "Action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {duplicateStates.map((item) => (
                      <tr key={item.rowIndex} className="border-b">
                        <td className="w-px p-2 text-right tabular-nums">{item.rowIndex + 1}</td>
                        <td className="min-w-40 p-2">
                          {t(duplicateReasonKeys[item.match.matchReason])}
                          {item.match.matchField && <span> · {t(duplicateFieldKeys[item.match.matchField])}</span>}
                          {item.match.vocabulary && (
                            <p className="max-w-72 break-words">
                              {item.match.vocabulary.term} → {item.match.vocabulary.label} · {t("productVocabulary.evidence", {
                                product: item.match.vocabulary.productId,
                                revision: item.match.vocabulary.revision,
                              })}
                            </p>
                          )}
                          {typeof item.match.previewValues.name === "string" && (
                            <p className="max-w-72 break-words text-muted-foreground">{item.match.previewValues.name}</p>
                          )}
                        </td>
                        <td className="max-w-60 break-words p-2">{item.match.candidateIds.join(", ") || "—"}</td>
                        <td className="w-px p-2">
                          <Select
                            value={item.action}
                            disabled={operationBusy}
                            onValueChange={(value) => duplicates.select(item.rowIndex, value)}
                          >
                            <SelectTrigger className="w-40" aria-label={t("settings.import.duplicateRowAction", { row: item.rowIndex + 1 })}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="review">{t("settings.import.duplicateReview")}</SelectItem>
                              <SelectItem value="skip">{t("settings.import.duplicateSkip", "Skip row")}</SelectItem>
                              <SelectItem value="import" disabled={reviewedProducts && existingProduct(item)}>
                                {t("settings.import.duplicateImport", "Import anyway")}
                              </SelectItem>
                              <SelectItem value="update" disabled>
                                {t("settings.import.duplicateUpdate", "Update existing")}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
          {previewNeedsCorrection ? (
            <p className="text-sm text-destructive">{correctionMessage}</p>
          ) : null}
          {previewErrors.length > 0 && !preparedPreview && !previewNeedsCorrection ? (
            <label className="flex items-center gap-2 text-sm text-destructive">
              <input
                type="checkbox"
                checked={confirmImportWithErrors}
                onChange={(e) => setConfirmImportWithErrors(e.target.checked)}
              />
              {t(
                "settings.import.overridePreviewErrors",
                "Import anyway despite {{count}} validation error(s)",
                { count: previewErrors.length },
              )}
            </label>
          ) : null}
        </div>
      ) : null}

      <div className={workspaceStyles.actions}>
        {showPreparedProduct ? <PreparedProductPreviewButton hintId={preparedHintId} organizationId={orgId} disabled={busy || analyze.isPending} onPreview={runPreparedPreview} /> : null}
        {step === "upload" && targetEntity === "stock_location" && csvText.trim() ? <Button type="button" variant="outline" disabled={busy || analyze.isPending} onClick={runPreparedLocationPreview}>{t("settings.import.preparedLocations", { defaultValue: "Preview prepared location CSV" })}</Button> : null}
        {step === "upload" && targetEntity === "contact" && csvText.trim() ? <Button type="button" variant="outline" disabled={operationBusy} onClick={runPreparedContactPreview}>{t("settings.import.preparedContacts", { defaultValue: "Preview prepared contact CSV" })}</Button> : null}
        {step === "import" && importRequest && !importedJobId ? <>
          <Button type="button" variant="outline" disabled={operationBusy} onClick={() => void runImport(true)}>{t("settings.importReview.checkResult", { defaultValue: "Check import result" })}</Button>
          <Button type="button" variant="outline" disabled={operationBusy} onClick={() => void runImport()}>{t("settings.importReview.retrySame", { defaultValue: "Retry same submission" })}</Button>
        </> : null}
        {(step === "upload" || step === "analyze") && csvText.trim() && !reviewedProducts && !(isWorkbookMode && workbookChoice !== "new") && !workbookProposal ? (
          <Button
            type="button"
            variant="secondary"
            disabled={operationBusy || !csvText.trim()}
            onClick={() => void runAnalyze()}
          >
            {analyze.isPending
              ? t("settings.import.analyzing", "Analyzing…")
              : t("settings.import.analyze", "Analyze with AI")}
          </Button>
        ) : null}
        {step === "map" && !isWorkbookMode ? (
          <Button type="button" disabled={operationBusy || needsChoice} onClick={() => void runPreview()}>
            {t("settings.import.preview", "Preview import")}
          </Button>
        ) : null}
        {isWorkbookMode && !workbookProposal && !workbookReceipt &&
          (workbookChoice === "new" ? step === "map" || step === "preview" : !!linkedWorkbook) ? (
          <Button type="button" disabled={operationBusy || (workbookChoice === "new" && needsChoice) || !sourceAdmissionId || !workbookRowKey || workbookIssues.length > 0} onClick={() => void reviewWorkbook()}>
            {t("settings.import.workbook.preview")}
          </Button>
        ) : null}
        {step === "preview" && !isWorkbookMode ? (
          <Button type="button" variant="outline" disabled={operationBusy || !companyId || !!reviewBatch || !REVIEW_TARGETS.has(trackedImportEntity(targetEntity)) || rows.length > 1000} onClick={() => void saveForReview()}>
            {t("settings.importReview.saveForReview", { defaultValue: "Save for review" })}
          </Button>
        ) : null}
        {step === "preview" && !isWorkbookMode ? (
          <Button type="button" disabled={operationBusy || !!duplicateBlock || previewNeedsCorrection || (preparedPreview && previewErrors.length > 0)} onClick={() => void runImport()}>
            {t("settings.import.run", "Import")}
          </Button>
        ) : null}
        {step === "preview" && (targetEntity === "sale_order" || (targetEntity === "product" && !preparedPreview)) && !workbookProposal ? (
          <Button type="button" variant="outline" disabled={operationBusy} onClick={() => setStep("map")}>
            {t("settings.import.editMapping")}
          </Button>
        ) : null}
        {step !== "upload" ? (
          <Button type="button" variant="outline" disabled={operationBusy || !!workbookProposal || (!!importRequest && !importedJobId)} onClick={resetFlow}>
            {t("settings.import.startOver", "Start over")}
          </Button>
        ) : null}
      </div>

      {showPreparedProduct && <p id={preparedHintId} className="text-xs text-muted-foreground">{t("settings.import.preparedProductsHint", { defaultValue: "Use exact CSV headers and explicit prices and units. No AI request is made. Uncertain rows can be saved for review." })}</p>}

      {recoveryError ? <p role="alert" className="text-sm text-destructive">{recoveryError}</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {status ? <p className="text-sm text-muted-foreground">{status}</p> : null}

      {importedJobId ? (
        <div className="space-y-2" data-testid="guided-import-result">
          <ModuleDataNotice state={exactJobState} />
          {exactJobState.status === "loading" ? <p role="status">{t("common.importAssistant.jobPending")}</p> : null}
          {exactJobState.status === "ready" ? (
            <>
              <ModuleDataNotice state={errorsState} />
              {errorsState.status === "loading" ? (
                <p role="status">{t("settings.importJob.errorsLoading", { defaultValue: "Loading import row errors…" })}</p>
              ) : null}
              <ImportJobStatusPanel
                job={activeJob}
                errors={errorsState.status === "ready" ? importErrorRows : []}
                fileName={String(activeJob?.fileName ?? activeJob?.file_name ?? "") || sourceFileName || undefined}
                onRollback={canReviewRollback ? () => void handleRollback() : undefined}
                isRollbackPending={rollbackImport.isPending}
                onLoadMoreErrors={errorsState.status === "ready" && importErrorsQuery.hasNextPage ? () => void importErrorsQuery.fetchNextPage() : undefined}
                isLoadingMoreErrors={importErrorsQuery.isFetchingNextPage}
              />
              {activeJob ? <SubmittedImportLinks key={activeJob.id} job={activeJob} organizationId={orgId} companyId={companyId} receipt={latestReceipt} /> : null}
              {activeJob && activeJob.status !== "rolled_back" && latestReceipt?.entity === "sale_order" && latestReceipt.records?.length && latestReceipt.jobId === importedJobId ? (
                <section className="space-y-2" data-testid="guided-import-saved-orders">
                  <h4 className="text-sm font-medium">{t("settings.import.savedOrders")}</h4>
                  <ul className="max-h-52 space-y-1 overflow-y-auto rounded border p-2 text-sm">
                    {latestReceipt.records?.map(({ recordId, rowNumber }) => (
                      <li key={recordId}>
                        <Link className="text-primary underline-offset-4 hover:underline" href={`/sales/orders/${recordId}`}>
                          {t("settings.import.savedOrderLink", { row: rowNumber, id: recordId })}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {!activeJob ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void exactJobQuery.refetch()}>
                  {t("common.refresh", "Refresh")}
                </Button>
              ) : null}
            </>
          ) : null}
          {rollbackConfirmId && canReviewRollback && String(activeJob?.id ?? "") === rollbackConfirmId ? (
            <div className="flex flex-wrap items-center gap-2 rounded border border-destructive/40 p-3 text-sm">
              <span>
                {(activeJob?.tableName ?? activeJob?.table_name) === "product"
                  ? t("settings.importJob.rollbackProducts", { defaultValue: "This deactivates the products created by this job. Other products stay unchanged." })
                  : t("settings.import.rollbackConfirm", "Rollback removes every record created by this import. Confirm rollback?")}
              </span>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={rollbackImport.isPending}
                onClick={() => void handleRollback()}
              >
                {t("settings.import.confirmRollback", "Confirm rollback")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRollbackConfirmId(null)}
              >
                {t("common.cancel", "Cancel")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2" data-testid="guided-import-history">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">
            {t("settings.import.recentImports", "Recent imports for this entity")}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={importJobsQuery.isFetching}
            onClick={() => void importJobsQuery.refetch()}
          >
            {t("common.refresh", "Refresh")}
          </Button>
        </div>
        <ModuleDataNotice state={historyState} />
        {entityJobs.length > 0 ? (
          <div className="overflow-x-auto rounded border text-xs">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-muted/50 text-left">
                  <th className="p-2">{t("settings.import.job", "Job")}</th>
                  <th className="p-2">{t("settings.import.status", "Status")}</th>
                  <th className="p-2">{t("settings.import.importedRows", "Imported")}</th>
                  <th className="p-2">{t("settings.import.errorRows", "Errors")}</th>
                  <th className="p-2">{t("settings.import.action", "Action")}</th>
                </tr>
              </thead>
              <tbody>
                {entityJobs.map((job) => {
                  const jobId = String(job.id ?? "")
                  return (
                    <tr key={jobId} className="border-b">
                      <td className="p-2">#{jobId}</td>
                      <td className="p-2">{String(job.status ?? "pending")}</td>
                      <td className="p-2">
                        {importJobCount(job, "importedRows", "imported_rows")}/
                        {importJobCount(job, "totalRows", "total_rows")}
                      </td>
                      <td className="p-2">{importJobCount(job, "errorRows", "error_rows")}</td>
                      <td className="p-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setRollbackConfirmId(null)
                            setImportedJobId(jobId)
                          }}
                        >
                          {t("settings.import.reviewJob", "Review")}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : historyState.status === "loading" ? (
          <p role="status" className="text-xs text-muted-foreground">{t("common.loading", "Loading…")}</p>
        ) : historyState.status === "ready" ? (
          <p className="text-xs text-muted-foreground">{t("settings.import.noRecentImports", "No tracked imports for this entity yet.")}</p>
        ) : null}
      </div>

      <FormModal
        open={saveTemplateOpen}
        onOpenChange={setSaveTemplateOpen}
        config={templateSaveFormConfig}
        onSubmit={handleSaveTemplate}
        isPending={saveTemplate.isPending}
        closeOnSubmit={false}
        showSubmitSuccessToast
      />

      {discardDialog}
    </div>
  )
})
