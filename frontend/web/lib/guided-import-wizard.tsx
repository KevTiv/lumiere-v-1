"use client"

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
import { csvImportInvalidatesQuery, fetchCsvImportReceipt, type CsvImportRequest } from "@lumiere/query-hooks/hooks/csv-import-request"
import { reduceImportSourceAdmission, sourceAdmissionForScope } from "./import-source-admission"
import { approvedMasterDataRows, startDurableImportRun } from "./durable-import-request"
import { buildGuidedImportCsv, guidedImportRequest, trackedImportEntity } from "./guided-import-request"
import { clearImportRecovery, importRecoveryKey, readImportRecovery, retainImportRequest, type ImportRecoveryScope } from "./guided-import-recovery"
import { previewPreparedProducts, type ProductImportReference } from "./prepared-product-preview"
import { previewPreparedLocations } from "./prepared-location-preview"
import { previewPreparedContacts } from "./prepared-contact-preview"
import { useProductCategories } from "@lumiere/query-hooks/hooks/inventory/products"
import { useUoms } from "@lumiere/query-hooks/hooks/inventory/uom"
import { useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@/lib/api-fetch"
import { REVIEW_TARGETS, reviewDatasetFromCsv, type ReviewedImportSource } from "./import-review-model"
import { resetHistoryQueries } from "./history-data"
import {
  useAnalyzeImportMapping,
  usePreviewImportMapping,
  type ImportAnalyzeResponse,
  type ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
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
import {
  defaultDuplicateActions,
  detectImportDuplicates,
  type ImportDuplicateAction,
  type ImportDuplicateRowState,
} from "@/lib/import-duplicate-detection"
import {
  IMPORT_ENTITY_GROUPS,
  WIZARD_IMPORT_ENTITIES,
  wizardEntitiesForGroup,
  wizardEntityByKey,
  type ImportEntityOption,
} from "@/lib/import-entities"
import {
  filterMappingForHeaders,
  readImportFile,
  type CsvSourceDelimiter,
} from "@/lib/import-spreadsheet-file"
import { previewAllImportRows } from "@/lib/import-preview-batches"

/** Radix Select cannot use "" as an item value; stands in for "no template". */
const NO_TEMPLATE = "__none__"

type WizardStep = "upload" | "analyze" | "map" | "preview" | "import"

function importJobCount(job: ImportJobRow, camel: keyof ImportJobRow, snake: keyof ImportJobRow) {
  return Number(job[camel] ?? job[snake] ?? 0)
}

export type GuidedImportWizardProps = {
  organizationId: number
  initialSource?: ReviewedImportSource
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

const ScopedGuidedImportWizard = forwardRef<GuidedImportWizardHandle, GuidedImportWizardProps & { recoveryScope: ImportRecoveryScope }>(function ScopedGuidedImportWizard({ organizationId, initialSource, onReviewSaved, onContinuationBlockChange, recoveryScope }, ref) {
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
  const contactsQuery = useContacts(orgId)
  const productsQuery = useProducts(orgId)

  const [wizardKey, setWizardKey] = useState(initialSource?.targetEntity ?? "contact")
  const [step, setStep] = useState<WizardStep>("upload")
  const [csvText, setCsvText] = useState(initialSource?.csv ?? "")
  const [headers, setHeaders] = useState<string[]>(initialParsed?.headers ?? [])
  const [rows, setRows] = useState<string[][]>(initialParsed?.rows ?? [])
  const [sourceFileName, setSourceFileName] = useState(initialSource?.fileName ?? "")
  const [sourceFormat, setSourceFormat] = useState<"csv" | "xlsx">("csv")
  const [sourceSheetName, setSourceSheetName] = useState<string | undefined>()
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
  const reviewBatch = useRef<string | undefined>(undefined)
  const scheduledExport = useRef<string | null>(null)
  const sourceAdmissionId = sourceAdmissionForScope(sourceAdmission, sourceScopeKey)
  useEffect(() => { dispatchSourceAdmission({ type: "scope", scopeKey: sourceScopeKey }) }, [sourceScopeKey])
  const [analysis, setAnalysis] = useState<ImportAnalyzeResponse | null>(null)
  const [preparedPreview, setPreparedPreview] = useState(false)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [previewResult, setPreviewResult] = useState<ImportPreviewResponse | null>(null)
  const [duplicateStates, setDuplicateStates] = useState<ImportDuplicateRowState[]>([])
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
  const [importRequest, setImportRequest] = useState<CsvImportRequest | null>(null)
  const importRequestRef = useRef<CsvImportRequest | null>(null)
  const submitting = useRef(false)
  const [recoveryReady, setRecoveryReady] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [rollbackConfirmId, setRollbackConfirmId] = useState<string | null>(null)
  const { confirm, dialog: discardDialog } = useConfirmDialog()
  const operationBusy = !recoveryReady || !!recoveryError || busy || readingFile || analyze.isPending || preview.isPending || saveTemplate.isPending
    || deleteTemplate.isPending || finalizeImport.isPending || rollbackImport.isPending || trackedImport.isPending
  const continuationBlock: GuidedImportContinuationBlock = operationBusy ? "busy" : importRequest && !importedJobId ? "unresolved" : null
  const currentWork = useRef({ busy: operationBusy, dirty: false, importedJobId })
  currentWork.current = { busy: operationBusy, dirty: !!csvText.trim() || headers.length > 0 || !!sourceFileName || Object.keys(mapping).length > 0, importedJobId }
  const draftRevision = useRef(0)
  const mounted = useRef(false)
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useLayoutEffect(() => { draftRevision.current += 1 }, [wizardKey, csvText, headers, rows, sourceFileName, sourceFormat, sourceSheetName, sourceAdmissionId, analysis, mapping, previewResult, duplicateStates, confirmImportWithErrors, selectedTemplateId, appliedTemplateId, importRequest, importedJobId, operationBusy])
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

  const entityOption = wizardEntityByKey(wizardKey) ?? wizardEntityByKey("contact")!
  const targetEntity = entityOption.tableName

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
    if (importRequestRef.current) {
      if (!currentWork.current.importedJobId) return false
      try { clearImportRecovery(window.localStorage, recoveryScope, importRequestRef.current.requestId) }
      catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
    }
    dispatchSourceAdmission({ type: "reset" })
    setSourceDelimiter(undefined)
    setStep("upload")
    setAnalysis(null)
    setPreparedPreview(false)
    setMapping({})
    setPreviewResult(null)
    setDuplicateStates([])
    setConfirmImportWithErrors(false)
    setStatus(null)
    setError(null)
    setSelectedTemplateId(null)
    setAppliedTemplateId(null)
    setImportedJobId(null)
    setImportRequest(null)
    reviewTask.current = undefined
    reviewBatch.current = undefined
    scheduledExport.current = null
    importRequestRef.current = null
    setRollbackConfirmId(null)
    analyze.reset()
    preview.reset()
    return true
  }, [analyze, preview, recoveryScope])

  useImperativeHandle(ref, () => ({
    async continueFromReview(source: ReviewedImportSource, savedTaskId?: string) {
      const blocked = (): GuidedImportContinuationBlock => currentWork.current.busy || readingFileRef.current
        ? "busy" : importRequestRef.current && !currentWork.current.importedJobId ? "unresolved" : null
      const explainBlock = (reason: Exclude<GuidedImportContinuationBlock, null>) => setError(reason === "busy"
        ? t("common.formSubmit.busy")
        : t("settings.importReview.resolveCurrent", { defaultValue: "Check the current import result before loading another source." }))
      const initialBlock = blocked()
      if (initialBlock) { explainBlock(initialBlock); return false }
      let parsed: ReturnType<typeof parseCsvText>
      try { parsed = parseCsvText(source.csv) } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false }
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
      reviewBatch.current = source.reviewId
      setWizardKey(source.targetEntity)
      setCsvText(source.csv); setHeaders(parsed.headers); setRows(parsed.rows)
      setSourceFileName(source.fileName); setSourceFormat("csv"); setSourceSheetName(undefined)
      return true
    },
  }), [confirm, resetFlow, t])

  const onEntityChange = useCallback(
    (nextKey: string) => {
      if (importRequestRef.current || currentWork.current.busy || readingFileRef.current) return
      if (!isWorkspaceImportTargetVisible(workspaceProfile, nextKey)) return
      setWizardKey(nextKey)
      resetFlow()
      setCsvText("")
      setHeaders([])
      setRows([])
      setSourceFileName("")
      setSourceFormat("csv")
      setSourceSheetName(undefined)
    },
    [resetFlow, workspaceProfile],
  )

  const onFile = useCallback(
    async (file: File | null) => {
      if (!file || importRequestRef.current || currentWork.current.busy || readingFileRef.current) return
      readingFileRef.current = true
      setReadingFile(true)
      const templateId = selectedTemplateId
      setError(null)
      resetFlow()
      setSelectedTemplateId(templateId)
      try {
        const parsed = await readImportFile(file, {
          companyId,
          csvDelimiter: csvDelimiter === "auto" ? undefined : csvDelimiter,
        })
        if (importRequestRef.current) return
        assertCsvSafeForAi(parsed.headers, parsed.rows)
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
    [resetFlow, selectedTemplateId, sourceScopeKey, companyId, csvDelimiter],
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
      const compatible = filterMappingForHeaders(prior, headers)
      setMapping(compatible)
      setAppliedTemplateId(templateId)
      setPreviewResult(null)
      setDuplicateStates([])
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
    setDuplicateStates([])
    setStep("analyze")
    try {
      const templateMatches = importMappingTemplateMatchesHeaders(selectedTemplate, headers)
      const priorMappings = filterMappingForHeaders(
        templateMatches ? priorMappingsFromTemplate(selectedTemplate) ?? {} : {},
        headers,
      )
      const result = await analyze.mutateAsync({
        targetEntity,
        headers,
        sampleRows: rows.slice(0, 50),
        csvText,
        ...(Object.keys(priorMappings).length > 0 ? { priorMappings } : {}),
      })
      setAnalysis(result)
      setAppliedTemplateId(Object.keys(priorMappings).length > 0 ? selectedTemplateId : null)
      setMapping(
        Object.keys(priorMappings).length > 0
          ? priorMappings
          : mappingRecordFromAnalysis(result),
      )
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

  const runPreparedPreview = (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => {
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedProducts({ csv: csvText, organizationId, categories, uoms })
      setAnalysis(result.analysis); setMapping(result.mapping); setPreviewResult(result.preview)
      setAppliedTemplateId(null); setPreparedPreview(true)
      setDuplicateStates(defaultDuplicateActions(detectImportDuplicates({ entity: entityOption, previewRows: result.preview.rows, mapping: result.mapping, products: productsQuery.data ?? [] })))
      setStep("preview")
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const runPreparedLocationPreview = () => {
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedLocations(csvText)
      setAnalysis(result.analysis); setMapping(result.mapping); setPreviewResult(result.preview)
      setAppliedTemplateId(null); setPreparedPreview(true); setDuplicateStates([])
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
      setDuplicateStates(defaultDuplicateActions(detectImportDuplicates({ entity: entityOption, previewRows: result.preview.rows, mapping: result.mapping, contacts: contactsQuery.data ?? [] })))
      setStep("preview")
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }

  const runPreview = useCallback(async () => {
    if (!csvText.trim() || Object.keys(mapping).length === 0) return
    setError(null)
    setStatus(null)
    setConfirmImportWithErrors(false)
    try {
      const result = await previewAllImportRows(
        { targetEntity, headers, rows, mapping },
        (batch) => preview.mutateAsync(batch),
      )
      setPreviewResult(result)
      const duplicates = detectImportDuplicates({
        entity: entityOption,
        previewRows: result.rows,
        mapping,
        contacts: (contactsQuery.data ?? []) as Record<string, unknown>[],
        products: (productsQuery.data ?? []) as Record<string, unknown>[],
      })
      setDuplicateStates(defaultDuplicateActions(duplicates))
      setStep("preview")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [contactsQuery.data, csvText, entityOption, headers, mapping, preview, productsQuery.data, rows, targetEntity])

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
      const dataset = await reviewDatasetFromCsv({ title: sourceFileName || entityOption.label, targetEntity, fileName: sourceFileName || "source.csv", csv: csvText, headers, rows, mapping, requiredFields: analysis?.mappings.filter(item => item.required).map(item => item.target_field) ?? [], issues: previewResult.validation_errors })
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
  const duplicateSkipCount = duplicateStates.filter((item) => item.action === "skip").length
  const mappedColumnCount = Object.values(mapping).filter((value) => value !== "__skip__").length

  const runImport = useCallback(async (lookupOnly = false) => {
    if (submitting.current || currentWork.current.busy || !mounted.current) return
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
      const skipRows = new Set(
        duplicateStates.filter((item) => item.action === "skip").map((item) => item.rowIndex),
      )
      const importCsv = importRequestRef.current?.csvData ?? buildGuidedImportCsv(headers, rows, mapping, skipRows, reviewTask.current)

      const request = importRequestRef.current ?? guidedImportRequest({ organizationId: orgId, companyId, entity: targetEntity, csv: importCsv, fileName: sourceFileName || "source.csv", sourceAdmissionId, reviewTaskId: reviewTask.current, companies: companiesQuery.data ?? [] })
      const taskId = reviewTask.current
      const batchId = reviewBatch.current
      const entity = request.entity
      if (!lookupOnly && !importRequestRef.current && taskId && batchId
        && (entity === "product" || entity === "contact" || entity === "stock_location")) {
        if (scheduledExport.current !== request.csvData) {
          await startDurableImportRun(taskId, {
            companyId,
            adapter: "tracked_master_data",
            config: { entity, csvData: request.csvData, fileName: request.fileName, currencyId: request.currencyId },
            rows: approvedMasterDataRows(request.csvData, batchId),
          })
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
    duplicateStates,
    finalizeImport,
    headers,
    importErrorsQuery,
    importJobsQuery,
    mapping,
    orgId,
    queryClient,
    recoveryScope,
    previewResult,
    previewErrors.length,
    previewNeedsCorrection,
    preparedPreview,
    rows,
    sourceFileName,
    sourceFormat,
    sourceSheetName,
    sourceAdmissionId,
    targetEntity,
    trackedImport,
    t,
  ])

  const handleSaveTemplate = useCallback(
    async (data: Record<string, unknown>) => {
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
    [headers, mapping, saveTemplate, selectedTemplateId, targetEntity, t],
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

  const setDuplicateAction = useCallback((rowIndex: number, action: ImportDuplicateAction) => {
    setDuplicateStates((prev) =>
      prev.map((item) => (item.rowIndex === rowIndex ? { ...item, action } : item)),
    )
  }, [])

  const handleRollback = useCallback(async () => {
    if (!activeJob?.id || !canReviewRollback || !canRollbackImportJob(activeJob)) return
    const jobId = String(activeJob.id)
    if (rollbackConfirmId !== jobId) {
      setRollbackConfirmId(jobId)
      return
    }
    setError(null)
    try {
      const refreshed = await exactJobQuery.refetch()
      const currentJob = refreshed.data?.find(job => String(job.id ?? "") === jobId)
      if (!mounted.current) return
      if (refreshed.isError || !canRollbackImportJob(currentJob) || currentJob?.status !== activeJob.status
        || currentJob?.metadata !== activeJob.metadata || currentJob?.importedRows !== activeJob.importedRows
        || currentJob?.tableName !== activeJob.tableName || currentJob?.fileName !== activeJob.fileName) {
        setRollbackConfirmId(null)
        throw new Error(t("settings.importJob.rollbackChanged", { defaultValue: "The import changed or is no longer eligible. Review its current status before requesting rollback again." }))
      }
      await rollbackImport.mutateAsync(BigInt(jobId))
      setRollbackConfirmId(null)
      setStatus(t("settings.import.rollbackComplete", "Import rolled back."))
      await Promise.all([importJobsQuery.refetch(), importErrorsQuery.refetch()])
    } catch (rollbackError) {
      setError(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
    }
  }, [activeJob, canReviewRollback, exactJobQuery, importErrorsQuery, importJobsQuery, rollbackConfirmId, rollbackImport, t])

  const showPreparedProduct = step === "upload" && targetEntity === "product" && Boolean(csvText.trim())

  return (
    <div className="rounded-lg border p-4 space-y-4" data-testid="guided-import-wizard">
      <div>
        <h3 className="text-sm font-medium">{t("settings.import.title", "Guided data import")}</h3>
        <p className="text-xs text-muted-foreground">{stepLabel}</p>
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">{t("settings.import.entity", "Entity")}</span>
          <Select value={wizardKey} onValueChange={onEntityChange} disabled={operationBusy || !!importRequest}>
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
            disabled={operationBusy || !!importRequest || preparedPreview}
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
            disabled={operationBusy || !!importRequest}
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
          disabled={operationBusy || !!importRequest}
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          chooseLabel={t("settings.import.file", "CSV or Excel file")}
          onSelect={(files) => void onFile(files[0] ?? null)}
          data-testid="guided-import-file"
        />
      </div>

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
          {t(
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
          />
          <div className="mt-3 flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSaveTemplateOpen(true)}
              disabled={operationBusy || Object.keys(mapping).length === 0}
            >
              {t("settings.import.saveTemplate", "Save template")}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "preview" && previewResult ? (
        <div className="space-y-4" data-testid="guided-import-preview">
          <div className="rounded-md border p-3" data-testid="guided-import-reconciliation">
            <p className="mb-2 text-sm font-medium">
              {t("settings.import.reconciliation", "Pre-import reconciliation")}
            </p>
            <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
              <div><span className="text-muted-foreground">{t("settings.import.sourceRows", "Source rows")}:</span> {rows.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewRows", "Previewed")}:</span> {previewResult.rows.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewErrors", "Errors")}:</span> {previewErrors.length}</div>
              <div><span className="text-muted-foreground">{t("settings.import.previewWarnings", "Warnings")}:</span> {previewWarnings}</div>
              <div><span className="text-muted-foreground">{t("settings.import.rowsToImport", "Rows to import")}:</span> {Math.max(0, rows.length - duplicateSkipCount)}</div>
            </div>
          </div>
          <ImportPreviewGrid preview={{ ...previewResult, rows: previewResult.rows.slice(0, 25) }} />
          {previewResult.rows.length > 25 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "settings.import.previewDisplayLimit",
                "All {{count}} rows were validated; the table shows the first 25.",
                { count: previewResult.rows.length },
              )}
            </p>
          ) : null}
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
                        <td className="min-w-40 p-2">{item.match.matchReason}</td>
                        <td className="w-px whitespace-nowrap p-2">{item.match.existingId}</td>
                        <td className="w-px p-2">
                          <Select
                            value={item.action}
                            onValueChange={(value) =>
                              setDuplicateAction(item.rowIndex, value as ImportDuplicateAction)
                            }
                          >
                            <SelectTrigger className="h-8 w-40">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="skip">{t("settings.import.duplicateSkip", "Skip row")}</SelectItem>
                              <SelectItem value="import">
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
        {(step === "upload" || step === "analyze") && csvText.trim() ? (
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
        {step === "map" ? (
          <Button type="button" disabled={operationBusy} onClick={() => void runPreview()}>
            {t("settings.import.preview", "Preview import")}
          </Button>
        ) : null}
        {step === "preview" ? (
          <Button type="button" variant="outline" disabled={operationBusy || !companyId || !REVIEW_TARGETS.has(targetEntity) || rows.length > 1000} onClick={() => void saveForReview()}>
            {t("settings.importReview.saveForReview", { defaultValue: "Save for review" })}
          </Button>
        ) : null}
        {step === "preview" ? (
          <Button type="button" disabled={operationBusy || previewNeedsCorrection || (preparedPreview && previewErrors.length > 0)} onClick={() => void runImport()}>
            {t("settings.import.run", "Import")}
          </Button>
        ) : null}
        {step !== "upload" ? (
          <Button type="button" variant="outline" disabled={operationBusy || (!!importRequest && !importedJobId)} onClick={resetFlow}>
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
                {t(
                  "settings.import.rollbackConfirm",
                  "Rollback removes every record created by this import. Confirm rollback?",
                )}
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
