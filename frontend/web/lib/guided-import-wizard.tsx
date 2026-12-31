"use client"

import { hasUnresolvedImportChoices } from "@lumiere/erp-shared/csv-import-transform"
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useReducer, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceImportTargetVisible } from "@lumiere/ui/lib/workspace-profile"
import { useTranslation } from "@lumiere/i18n"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useTrackedCsvImport } from "@lumiere/query-hooks/hooks/tracked-csv-import"
import { supportsSavedNativeImport, supportsSubmittedRows, type CsvImportReceipt, type CsvImportRequest } from "@lumiere/query-hooks/hooks/csv-import-request"
import { reduceImportSourceAdmission, sourceAdmissionForScope } from "./import-source-admission"
import { previewSubmittedReview } from "./submitted-import-preview"
import { approvedMasterDataRows, startDurableImportRun } from "./durable-import-request"
import { buildGuidedImportCsv, guidedCustomColumns, guidedImportRequest, trackedImportEntity } from "./guided-import-request"
import { clearImportRecovery, importRecoveryKey, type ImportRecoveryScope } from "./guided-import-recovery"
import { rollbackReviewedImport } from "./reviewed-import-rollback"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { ReviewedImportSource } from "./import-review-model"
import {
  useAnalyzeImportMapping,
  usePreviewImportMapping,
  type ImportAnalyzeResponse,
  type ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"
import {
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
import { FormModal, selectedTemplateRow } from "@lumiere/ui"
import { useImportDuplicateReview } from "./use-import-duplicate-review"
import { WIZARD_IMPORT_ENTITIES, wizardEntityByKey } from "@/lib/import-entities"
import type { CsvSourceDelimiter, WorkbookWorksheetChoices } from "@/lib/import-spreadsheet-file"
import type { PendingWorkbookReview } from "./sales-workbook-formula-review"
import { fetchSaleOrderCustomFields } from "@/lib/sale-order-custom-fields"
import {
  buildDelimiterLabels,
  buildTemplateSaveFormConfig,
  wizardStepLabel,
  type GuidedImportContinuationBlock,
  type GuidedImportWizardHandle,
  type GuidedImportWizardProps,
  type WizardStep,
} from "./guided-import-wizard/helpers"
import { useGuidedWorkbook } from "./guided-import-wizard/use-guided-workbook"
import { useGuidedImportPreparation } from "./guided-import-wizard/use-guided-import-preparation"
import { executeTrackedCsvImport, useImportRecoveryRestore } from "./guided-import-wizard/use-guided-import-execution"
import { GuidedImportUploadControls } from "./guided-import-wizard/upload-controls"
import { GuidedImportWorkbookSection } from "./guided-import-wizard/workbook-section"
import { GuidedImportMappingStep, GuidedImportPreviewStep } from "./guided-import-wizard/mapping-and-preview-step"
import { GuidedImportActionBar, GuidedImportHistoryTable, GuidedImportResultPanel } from "./guided-import-wizard/result-and-history"

export type { GuidedImportContinuationBlock, GuidedImportWizardHandle, GuidedImportWizardProps }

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
  const delimiterLabels = useMemo(() => buildDelimiterLabels(t), [t])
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
  const [importRequest, setImportRequest] = useState<CsvImportRequest | null>(null)
  const importRequestRef = useRef<CsvImportRequest | null>(null)
  const submitting = useRef(false)
  const [recoveryReady, setRecoveryReady] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [rollbackConfirmId, setRollbackConfirmId] = useState<string | null>(null)
  const { confirm, dialog: discardDialog } = useConfirmDialog()
  const mounted = useRef(false)
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const currentWork = useRef({ busy: false, dirty: false, importedJobId: null as string | null })

  const targetEntity = entityOption.tableName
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
    if (!canLoadCustomFields) throw new Error(t("settings.import.customFieldSourceRequired"))
    if (new Set(customColumns.map(({ key }) => key)).size !== customColumns.length)
      throw new Error(t("settings.import.customFieldDuplicate"))
    const refreshed = await customFields.refetch()
    if (refreshed.isError || customColumns.some(({ key }) => !refreshed.data?.fields.some((field) => field.key === key)))
      throw new Error(t("settings.import.customFieldUnavailable"))
  }, [canLoadCustomFields, customColumns, customFields.refetch, t])

  const workbook = useGuidedWorkbook({
    organizationId, companyId, actor: recoveryScope.actor, sourceScopeKey, targetEntity,
    connectedWorkbooks, initialSource, initialWorkbookId, initialWorkbookProposalId, recoveryReady,
    importRequest, importRequestRef, sourceAdmissionId, sourceSha256, sourceFileName, headers, rows,
    mapping, needsChoice, currentWork, submitting, mounted, setWizardKey, setBusy, setError,
    setStatus, validateCustomMapping,
  })

  const operationBusy = !recoveryReady || !!recoveryError || busy || readingFile || workbook.workbookRecovery === "loading" || analyze.isPending || preview.isPending || saveTemplate.isPending
    || deleteTemplate.isPending || finalizeImport.isPending || rollbackImport.isPending || trackedImport.isPending
  const continuationBlock: GuidedImportContinuationBlock = operationBusy ? "busy" : importRequest && !importedJobId ? "unresolved" : null
  currentWork.current = {
    busy: operationBusy,
    dirty: !!worksheetChoices || !!pendingWorkbook || !!csvText.trim() || headers.length > 0 || !!sourceFileName || Object.keys(mapping).length > 0 || !!workbook.workbookProposal,
    importedJobId,
  }
  const draftRevision = useRef(0)
  useLayoutEffect(() => { draftRevision.current += 1 }, [wizardKey, csvText, headers, rows, sourceFileName, sourceFormat, sourceSheetName, sourceAdmissionId, analysis, mapping, previewResult, duplicateStates, confirmImportWithErrors, selectedTemplateId, appliedTemplateId, importRequest, importedJobId, operationBusy, workbook.workbookChoice, workbook.workbookName, workbook.workbookKeyColumn, workbook.workbookProposal, workbook.workbookConsent])
  useLayoutEffect(() => { onContinuationBlockChange?.(continuationBlock) }, [continuationBlock, onContinuationBlockChange])

  useImportRecoveryRestore({
    recoveryScope, t, importRequestRef, dispatchSourceAdmission, setImportRequest, setWizardKey,
    setCsvText, setHeaders, setRows, setSourceFileName, setStep, setStatus, setRecoveryReady,
    setRecoveryError,
  })

  const entityTemplates = templatesForEntity((templatesQuery.data ?? []) as ImportMappingTemplateRow[], targetEntity)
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

  const stepLabel = useMemo(() => wizardStepLabel(t, step), [step, t])

  const templateSaveFormConfig = useMemo(() => buildTemplateSaveFormConfig(t, entityOption.label), [entityOption.label, t])

  const resetFlow = useCallback(() => {
    if (workbook.workbookProposal) return false
    if (importRequestRef.current) {
      if (!currentWork.current.importedJobId) return false
      try { clearImportRecovery(window.localStorage, recoveryScope, importRequestRef.current.requestId) }
      catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
    }
    dispatchSourceAdmission({ type: "reset" })
    setPendingWorkbook(null); setWorksheetChoices(null); setSourceSha256(undefined)
    workbook.setWorkbookReceipt(null); workbook.setWorkbookConsent(false); setSourceDelimiter(undefined)
    setStep("upload"); setAnalysis(null); setPreparedPreview(false); setMapping({})
    setPreviewResult(null); setConfirmImportWithErrors(false); setStatus(null); setError(null)
    setSelectedTemplateId(null); setAppliedTemplateId(null); setImportedJobId(null)
    setLatestReceipt(null); setImportRequest(null)
    if (reviewTask.current) {
      // Start over must not turn a saved task export into an untracked upload.
      setCsvText(""); setHeaders([]); setRows([]); setSourceFileName("")
    }
    setProductDigest(undefined); reviewTask.current = undefined; setReviewBatch(undefined)
    scheduledExport.current = null; importRequestRef.current = null; setRollbackConfirmId(null)
    analyze.reset(); preview.reset()
    return true
  }, [analyze, preview, recoveryScope, workbook.setWorkbookConsent, workbook.setWorkbookReceipt, workbook.workbookProposal])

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
      if (importRequestRef.current || currentWork.current.busy || readingFileRef.current || workbook.workbookProposal) return
      if (!isWorkspaceImportTargetVisible(workspaceProfile, nextKey)) return
      setWizardKey(nextKey)
      resetFlow()
      workbook.setWorkbookChoice(""); workbook.setWorkbookName(undefined); workbook.setWorkbookKeyColumn("")
      setCsvText(""); setHeaders([]); setRows([]); setSourceFileName(""); setSourceFormat("csv"); setSourceSheetName(undefined)
    },
    [resetFlow, workbook.setWorkbookChoice, workbook.setWorkbookKeyColumn, workbook.setWorkbookName, workbook.workbookProposal, workspaceProfile],
  )

  const preparation = useGuidedImportPreparation({
    organizationId, companyId, actor: recoveryScope.actor, sourceScopeKey, targetEntity, entityOption,
    csvDelimiter, csvText, headers, rows, sourceFileName, analysis, mapping, needsChoice, preparedPreview,
    previewResult, customColumns, entityTemplates, selectedTemplate, selectedTemplateId, reviewBatch,
    companiesData: companiesQuery.data, workbookProposal: workbook.workbookProposal, analyze, preview,
    importRequestRef, currentWork, readingFileRef, submitting, mounted, reviewTask, dispatchSourceAdmission,
    resetFlow, validateCustomMapping, setReadingFile, setBusy, setError, setStatus, setStep, setCsvText,
    setHeaders, setRows, setSourceFileName, setSourceFormat, setSourceSheetName, setSourceSha256,
    setSourceDelimiter, setWorksheetChoices, setPendingWorkbook, setSelectedTemplateId, setAppliedTemplateId,
    setAnalysis, setMapping, setPreviewResult, setPreparedPreview, setConfirmImportWithErrors, setProductDigest,
    onReviewSaved,
  })

  const previewErrors = useMemo(() => (previewResult?.validation_errors ?? []).filter((item) => item.severity === "error"), [previewResult])
  const previewNeedsCorrection = previewErrors.some((item) => item.requires_correction)
  const correctionMessage = t("settings.import.correctionRequired", {
    defaultValue: "Correct the number formats or column mappings before importing. You can save the source for review.",
  })
  const previewWarnings = previewResult?.warnings.length ?? 0
  const mappedColumnCount = Object.values(mapping).filter((value) => value !== "__skip__").length

  const runImport = useCallback(async (lookupOnly = false) => {
    if (submitting.current || currentWork.current.busy || !mounted.current) return
    if (workbook.isWorkbookMode || !csvText.trim()) return
    if (!companyId) { setError(t("settings.importReview.companyRequired", { defaultValue: "Select an operating company to review source data." })); return }
    if (!importRequestRef.current && (!previewResult || previewResult.rows.length !== rows.length)) {
      setError(t("settings.import.fullPreviewRequired", "Every source row must pass preview before import. Run preview again."))
      return
    }
    if (!importRequestRef.current && duplicateBlock) { setError(duplicateBlock); return }
    if (!importRequestRef.current && previewNeedsCorrection) { setError(correctionMessage); return }
    if (!importRequestRef.current && previewErrors.length > 0 && (preparedPreview || !confirmImportWithErrors)) {
      setError(t("settings.import.confirmErrorsRequired", "Preview has validation errors. Confirm override to import anyway."))
      return
    }

    setError(null); setStatus(null); setBusy(true); submitting.current = true
    try {
      if (!importRequestRef.current) {
        await validateCustomMapping()
        const current = () => mounted.current && currentDuplicates.current === duplicateStates
        if (!current() || !(await revalidateDuplicates()) || !current()) {
          throw new Error(t("settings.import.duplicatesChanged"))
        }
      }
      const skipRows = new Set(duplicateStates.filter((item) => item.action === "skip").map((item) => item.rowIndex))
      const importCsv = importRequestRef.current?.csvData ?? buildGuidedImportCsv(headers, rows, mapping, skipRows, reviewTask.current, targetEntity)
      const request = importRequestRef.current ?? guidedImportRequest({ organizationId: orgId, companyId, entity: targetEntity, csv: importCsv, fileName: sourceFileName || "source.csv", sourceAdmissionId, reviewTaskId: reviewTask.current, companies: companiesQuery.data ?? [] })
      const taskId = reviewTask.current
      const batchId = reviewBatch
      const entity = request.entity
      if (!lookupOnly && !importRequestRef.current && taskId && batchId && supportsSavedNativeImport(entity)) {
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
      await executeTrackedCsvImport({
        request, lookupOnly, recoveryScope, targetEntity, appliedTemplateId, sourceFileName,
        sourceFormat, sourceSheetName, rowsLength: rows.length, previewResult,
        previewErrorsCount: previewErrors.length, duplicatesSkipped: skipRows.size, mapping, t,
        queryClient, trackedImport, finalizeImport,
        refetchJobs: () => importJobsQuery.refetch(),
        refetchErrors: () => importErrorsQuery.refetch(),
        mounted, importRequestRef, setImportRequest, setStep, setImportedJobId, setLatestReceipt,
        setStatus, setError,
      })
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e))
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }, [
    appliedTemplateId, companiesQuery.data, companyId, confirmImportWithErrors, correctionMessage, csvText,
    duplicateBlock, duplicateStates, revalidateDuplicates, finalizeImport, headers, importErrorsQuery,
    importJobsQuery, workbook.isWorkbookMode, mapping, orgId, queryClient, recoveryScope, previewResult,
    previewErrors.length, previewNeedsCorrection, preparedPreview, productDigest, reviewBatch, rows,
    sourceFileName, sourceFormat, sourceSheetName, sourceAdmissionId, targetEntity, trackedImport, t,
    validateCustomMapping,
  ])

  const handleSaveTemplate = useCallback(
    async (data: Record<string, unknown>) => {
      if (needsChoice) throw new Error(t("common.importAssistant.mappingChoice.required"))
      const name = String(data.name ?? "").trim()
      if (!name) throw new Error(t("settings.import.templateNameRequired", "Template name is required"))
      await saveTemplate.mutateAsync({ name, tableName: targetEntity, mapping, headers, templateId: selectedTemplateId != null ? BigInt(selectedTemplateId) : null })
      setSaveTemplateOpen(false)
      setStatus(t("settings.import.templateSaved", "Mapping template saved."))
    },
    [headers, mapping, needsChoice, saveTemplate, selectedTemplateId, targetEntity, t],
  )

  const handleDeleteTemplate = useCallback(async () => {
    if (!selectedTemplateId || deleteTemplate.isPending) return
    try { await deleteTemplate.mutateAsync(BigInt(selectedTemplateId)) }
    catch { return }
    setSelectedTemplateId(null); setAppliedTemplateId(null); setDeleteConfirmOpen(false)
    setStatus(t("settings.import.templateDeleted", "Mapping template deleted."))
  }, [deleteTemplate, selectedTemplateId, t])

  const handleRollback = useCallback(async () => {
    if (!activeJob?.id || !canReviewRollback || !canRollbackImportJob(activeJob)) return
    const jobId = String(activeJob.id)
    if (rollbackConfirmId !== jobId) { setRollbackConfirmId(jobId); return }
    setError(null)
    try {
      setRollbackConfirmId(null)
      await rollbackReviewedImport(activeJob, exactJobQuery.refetch, rollbackImport.mutateAsync, () => mounted.current)
      setStatus(t("settings.import.rollbackComplete", "Import rolled back."))
      await Promise.all([importJobsQuery.refetch(), importErrorsQuery.refetch()])
    } catch (rollbackError) { setError(rollbackError instanceof Error ? rollbackError.message : String(rollbackError)) }
  }, [activeJob, canReviewRollback, exactJobQuery, importErrorsQuery, importJobsQuery, rollbackConfirmId, rollbackImport, t])

  return (
    <div className="rounded-(--panel-radius) border p-(--panel-padding) space-y-(--section-gap)" data-testid="guided-import-wizard">
      <div>
        <h3 className="text-sm font-semibold">{t("settings.import.title", "Guided data import")}</h3>
        <p className="text-xs text-muted-foreground">{stepLabel}</p>
      </div>

      <GuidedImportUploadControls
        workspaceProfile={workspaceProfile}
        wizardKey={wizardKey}
        targetEntity={targetEntity}
        onEntityChange={onEntityChange}
        operationBusy={operationBusy}
        hasImportRequest={!!importRequest}
        hasWorkbookProposal={!!workbook.workbookProposal}
        preparedPreview={preparedPreview}
        isWorkbookMode={workbook.isWorkbookMode}
        workbookChoice={workbook.workbookChoice}
        selectedTemplateId={selectedTemplateId}
        entityTemplates={entityTemplates}
        onSelectTemplate={(next) => { setSelectedTemplateId(next); preparation.applyTemplateMapping(next) }}
        csvDelimiter={csvDelimiter}
        delimiterLabels={delimiterLabels}
        onCsvDelimiterChange={setCsvDelimiter}
        onFile={preparation.onFile}
        worksheetChoices={worksheetChoices}
        pendingWorkbook={pendingWorkbook}
        sourceFileName={sourceFileName}
        sourceFormat={sourceFormat}
        sourceDelimiter={sourceDelimiter}
        sourceSheetName={sourceSheetName}
        rowCount={rows.length}
        deleteConfirmOpen={deleteConfirmOpen}
        setDeleteConfirmOpen={setDeleteConfirmOpen}
        deleteTemplatePending={deleteTemplate.isPending}
        deleteTemplateError={deleteTemplate.error}
        onResetDeleteTemplate={deleteTemplate.reset}
        onDeleteTemplate={handleDeleteTemplate}
      />

      <GuidedImportWorkbookSection
        connectedWorkbooks={connectedWorkbooks}
        companyId={companyId}
        sourceScopeKey={sourceScopeKey}
        sourceFileName={sourceFileName}
        sourceSha256={sourceSha256}
        sourceDelimiter={sourceDelimiter}
        headers={headers}
        hasImportRequest={!!importRequest}
        operationBusy={operationBusy}
        workbook={workbook}
        onPullFile={(file) => void preparation.onFile(file)}
        onChoiceResetFeedback={() => { setError(null); setStatus(null) }}
      />

      {step === "map" && analysis ? (
        <GuidedImportMappingStep
          headers={headers}
          analysis={analysis}
          mapping={mapping}
          mappedColumnCount={mappedColumnCount}
          onMappingChange={setMapping}
          customFieldOptions={customFieldOptions}
          canLoadCustomFields={canLoadCustomFields}
          customFieldsError={customFields.isError}
          disabled={operationBusy || !!workbook.workbookProposal || (workbook.isWorkbookMode && workbook.workbookChoice !== "new")}
          operationBusy={operationBusy}
          needsChoice={needsChoice}
          onOpenSaveTemplate={() => setSaveTemplateOpen(true)}
        />
      ) : null}

      {step === "preview" && previewResult ? (
        <GuidedImportPreviewStep
          rows={rows}
          previewResult={previewResult}
          previewErrorsCount={previewErrors.length}
          previewWarnings={previewWarnings}
          previewNeedsCorrection={previewNeedsCorrection}
          correctionMessage={correctionMessage}
          preparedPreview={preparedPreview}
          productDigest={productDigest}
          customColumns={customColumns}
          customFieldOptions={customFieldOptions}
          duplicates={duplicates}
          duplicateBlock={duplicateBlock}
          reviewedProducts={reviewedProducts}
          operationBusy={operationBusy}
          confirmImportWithErrors={confirmImportWithErrors}
          setConfirmImportWithErrors={setConfirmImportWithErrors}
        />
      ) : null}

      <GuidedImportActionBar
        orgId={orgId}
        companyId={companyId}
        step={step}
        targetEntity={targetEntity}
        hasCsvText={Boolean(csvText.trim())}
        rowCount={rows.length}
        busy={busy}
        analyzePending={analyze.isPending}
        operationBusy={operationBusy}
        hasImportRequest={!!importRequest}
        hasImportedJobId={!!importedJobId}
        reviewedProducts={reviewedProducts}
        isWorkbookMode={workbook.isWorkbookMode}
        workbookChoice={workbook.workbookChoice}
        hasWorkbookProposal={!!workbook.workbookProposal}
        hasWorkbookReceipt={!!workbook.workbookReceipt}
        hasLinkedWorkbook={!!workbook.linkedWorkbook}
        hasSourceAdmissionId={!!sourceAdmissionId}
        hasWorkbookRowKey={!!workbook.workbookRowKey}
        hasWorkbookIssues={workbook.workbookIssues.length > 0}
        needsChoice={needsChoice}
        hasReviewBatch={!!reviewBatch}
        duplicateBlock={duplicateBlock}
        previewNeedsCorrection={previewNeedsCorrection}
        preparedPreview={preparedPreview}
        previewErrorsCount={previewErrors.length}
        recoveryError={recoveryError}
        error={error}
        status={status}
        onPreparedPreview={preparation.runPreparedPreview}
        onPreparedLocationPreview={preparation.runPreparedLocationPreview}
        onPreparedContactPreview={preparation.runPreparedContactPreview}
        onCheckImportResult={() => void runImport(true)}
        onRunImport={() => void runImport()}
        onRunAnalyze={() => void preparation.runAnalyze()}
        onRunPreview={() => void preparation.runPreview()}
        onReviewWorkbook={() => void workbook.reviewWorkbook()}
        onSaveForReview={() => void preparation.saveForReview()}
        onEditMapping={() => setStep("map")}
        onResetFlow={resetFlow}
      />

      {importedJobId ? (
        <GuidedImportResultPanel
          orgId={orgId}
          companyId={companyId}
          importedJobId={importedJobId}
          exactJobState={exactJobState}
          errorsState={errorsState}
          activeJob={activeJob}
          importErrorRows={importErrorRows}
          sourceFileName={sourceFileName}
          latestReceipt={latestReceipt}
          canReviewRollback={canReviewRollback}
          rollbackPending={rollbackImport.isPending}
          rollbackConfirmId={rollbackConfirmId}
          hasMoreErrors={Boolean(importErrorsQuery.hasNextPage)}
          isLoadingMoreErrors={importErrorsQuery.isFetchingNextPage}
          onRollback={() => void handleRollback()}
          onCancelRollback={() => setRollbackConfirmId(null)}
          onLoadMoreErrors={() => void importErrorsQuery.fetchNextPage()}
          onRefreshExactJob={() => void exactJobQuery.refetch()}
        />
      ) : null}

      <GuidedImportHistoryTable
        historyState={historyState}
        entityJobs={entityJobs}
        isFetching={importJobsQuery.isFetching}
        onRefresh={() => void importJobsQuery.refetch()}
        onReviewJob={(jobId) => { setRollbackConfirmId(null); setImportedJobId(jobId) }}
      />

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
