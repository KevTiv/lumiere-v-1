"use client"

import { hasUnresolvedImportChoices, reviewImportMapping } from "@lumiere/erp-shared/csv-import-transform"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  assertCsvSafeForAi,
  buildCanonicalCsv,
  parseCsvText,
  type CsvSafetyReport,
} from "@lumiere/erp-shared"
import type { ImportBundleDefinition } from "@lumiere/erp-shared/csv-import-bundles"
import {
  buildBundleLineCsv,
  buildBundleParentCsv,
  detectParentLinkSourceColumn,
  splitImportBundleCsv,
} from "@lumiere/erp-shared/csv-import-bundles"
import {
  buildRetryFileName,
  filterRowsForRetry,
  uniqueFailedRowNumbers,
  type ImportRetryContext,
} from "@lumiere/erp-shared/csv-import-retry"
import {
  useAnalyzeImportMapping,
  usePreviewImportMapping,
  type ImportAnalyzeResponse,
  type ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"
import {
  resolveAssistantImportJob,
  sha256Hex,
  type ImportJobEffectProjection,
  type ImportJobRecordRef,
} from "@lumiere/query-hooks/hooks/form-import-effect"
import {
  errorsForJob,
  jobsForEntity,
  useImportJobErrors,
  useImportJobs,
  useRollbackImportJob,
  type ImportJobErrorRow,
  type ImportJobRow,
} from "@lumiere/query-hooks/hooks/import-jobs"
import {
  importMappingTemplateMatchesHeaders,
  templatesForEntity,
  useDeleteImportMappingTemplate,
  useFinalizeImportAssistantJob,
  useImportMappingTemplates,
  useSaveImportMappingTemplate,
  type ImportMappingTemplateRow,
} from "@lumiere/query-hooks/hooks/import-mapping-templates"
import { AlertCircle, CheckCircle2 } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"

import { Badge } from "../components/badge"
import { Button } from "../components/button"
import {
  Dialog,
  DialogDescription,
  DialogSkeleton,
  DialogTitle,
} from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "../components/erp-modal"
import { FileUploadField } from "../components/file-upload-field"
import { Label } from "../components/label"
import { ImportJobHistoryPanel } from "./import-job-history-panel"
import { ImportJobStatusPanel } from "./import-job-status-panel"
import {
  headersForMapping,
  ImportMappingTable,
  lineAnalysisFromBundle,
  mappingRecordFromAnalysis,
  mappingRecordFromLineBundle,
} from "./import-mapping-table"
import { ImportPreviewGrid } from "./import-preview-grid"
import type { ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "../pages/module-data-notice"
import {
  ImportTemplateControls,
  priorMappingsFromTemplate,
  selectedTemplateRow,
} from "./import-template-controls"

type WizardStep = "upload" | "map" | "preview" | "done"

export type ImportAssistantWizardProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: number
  targetEntity: string
  importJobTableName?: string
  title: string
  onImport: (csvData: string) => Promise<void | ImportJobRecordRef>
  isImportPending?: boolean
  /** Gate new work without discarding an already submitted import or its results. */
  sourceState?: ModuleDataState
  importBundle?: ImportBundleDefinition
  onImportLines?: (lineCsv: string) => Promise<void>
  resolveOrderIds?: (refs: string[]) => Promise<Map<string, string>>
  initialRetry?: ImportRetryContext | null
  onSuccess?: (args: {
    fileName: string
    rowCount: number
    mapping: Record<string, string>
  }) => void
}

export function ImportAssistantWizard({
  open,
  onOpenChange,
  organizationId,
  targetEntity,
  importJobTableName,
  title,
  onImport,
  isImportPending = false,
  sourceState,
  importBundle,
  onImportLines,
  resolveOrderIds,
  initialRetry = null,
  onSuccess,
}: ImportAssistantWizardProps) {
  const { t } = useTranslation()
  const orgId = BigInt(organizationId)
  const analyze = useAnalyzeImportMapping()
  const preview = usePreviewImportMapping()
  const { reset: resetAnalysis } = analyze
  const { reset: resetPreview } = preview
  const saveTemplate = useSaveImportMappingTemplate(orgId)
  const deleteTemplate = useDeleteImportMappingTemplate(orgId)
  const finalizeJob = useFinalizeImportAssistantJob(orgId)
  const rollbackJob = useRollbackImportJob(orgId)
  const templatesQuery = useImportMappingTemplates(orgId, open)
  const jobTable = importJobTableName ?? targetEntity

  const [step, setStep] = useState<WizardStep>("upload")
  const [isReading, setIsReading] = useState(false)
  const [fileName, setFileName] = useState("")
  const [csvText, setCsvText] = useState("")
  const [headers, setHeaders] = useState<string[]>([])
  const [rows, setRows] = useState<string[][]>([])
  const [safety, setSafety] = useState<CsvSafetyReport | null>(null)
  const [lineChoices, setLineChoices] = useState<ImportPreviewResponse["mapping_choices"]>()
  const [analysis, setAnalysis] = useState<ImportAnalyzeResponse | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [lineMapping, setLineMapping] = useState<Record<string, string>>({})
  const [previewResult, setPreviewResult] = useState<ImportPreviewResponse | null>(null)
  const [linePreviewResult, setLinePreviewResult] = useState<ImportPreviewResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isRetrySession, setIsRetrySession] = useState(false)
  const [trackJobs, setTrackJobs] = useState(false)
  const [receipt, setReceipt] = useState<ImportJobRecordRef | null>(null)
  const [lineReceipt, setLineReceipt] = useState<ImportJobRecordRef | null>(null)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)
  const [templateSaveName, setTemplateSaveName] = useState("")
  const [appliedTemplateId, setAppliedTemplateId] = useState<string | null>(null)
  const [rollingBackJobId, setRollingBackJobId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submissionStarted, setSubmissionStarted] = useState(false)
  const submissionStartedRef = useRef(false)
  const importCompletedRef = useRef(false)
  const sourceReady = sourceState === undefined || sourceState.status === "ready"
  const sourceReadyRef = useRef(sourceReady)
  const sourceEpochRef = useRef(0)
  if (sourceReadyRef.current && !sourceReady) sourceEpochRef.current += 1
  sourceReadyRef.current = sourceReady
  const importBusy = isImportPending || isSubmitting
  const showDraft = sourceReady || submissionStarted
  const finalizedJobIdRef = useRef<string | null>(null)

  const entityTemplates = templatesForEntity(
    (templatesQuery.data ?? []) as ImportMappingTemplateRow[],
    targetEntity,
  )
  const selectedTemplate = selectedTemplateRow(entityTemplates, selectedTemplateId)
  const bundleActive = Boolean(importBundle && analysis?.bundle)
  const bundleAnalysis = analysis ? lineAnalysisFromBundle(analysis) : null
  const lineAnalysis = bundleAnalysis && { ...bundleAnalysis, mapping_choices: lineChoices }
  const needsChoice = hasUnresolvedImportChoices(mapping, analysis?.mapping_choices)
    || (bundleActive && hasUnresolvedImportChoices(lineMapping, lineChoices))
  const parentHeaders = headersForMapping(headers, mapping)
  const lineHeaders = headersForMapping(headers, lineMapping)

  const jobsQuery = useImportJobs(orgId, trackJobs && step === "done")
  const errorsQuery = useImportJobErrors(orgId, trackJobs && step === "done")
  // History is for manual inspection. Never use its ordering to select the
  // submission that receives metadata, error rows or a rollback action.
  const jobs = jobsQuery.data as (ImportJobRow & ImportJobEffectProjection)[] | undefined
  const submittedJobFor = (ref: ImportJobRecordRef | null, table: string | undefined) => {
    if (!ref || !table) return undefined
    const matches = jobs?.filter((row) =>
      parseRecordId(row.organizationId ?? row.organization_id) === orgId &&
      parseRecordId(row.id)?.toString() === ref.id &&
      (row.tableName ?? row.table_name) === table,
    )
    return matches?.length === 1 ? matches[0] : undefined
  }
  const submittedJob = submittedJobFor(receipt, jobTable)
  const submittedLines = submittedJobFor(lineReceipt, importBundle?.lineEntity)
  const entityJobs = jobsForEntity(jobs, jobTable)
  const jobErrors = errorsForJob((errorsQuery.data ?? []) as ImportJobErrorRow[], submittedJob)
  const failedRowNumbers = uniqueFailedRowNumbers(jobErrors)

  const reset = useCallback(() => {
    setStep("upload")
    setFileName("")
    setCsvText("")
    setHeaders([])
    setRows([])
    setSafety(null)
    setLineChoices(undefined)
    setAnalysis(null)
    setMapping({})
    setLineMapping({})
    setPreviewResult(null)
    setLinePreviewResult(null)
    setError(null)
    setIsRetrySession(false)
    setTrackJobs(false)
    setReceipt(null)
    setLineReceipt(null)
    setSelectedTemplateId(null)
    setTemplateSaveName("")
    setAppliedTemplateId(null)
    setRollingBackJobId(null)
    setIsSubmitting(false)
    setSubmissionStarted(false)
    submissionStartedRef.current = false
    importCompletedRef.current = false
    finalizedJobIdRef.current = null
    resetAnalysis()
    resetPreview()
  }, [resetAnalysis, resetPreview])

  useEffect(() => {
    if (!open && !isSubmitting) reset()
  }, [open, isSubmitting, reset])

  useEffect(() => {
    if (sourceReady || submissionStartedRef.current) return
    setPreviewResult(null)
    setLinePreviewResult(null)
    setStep((current) => current === "preview" ? "map" : current)
  }, [sourceReady])

  const finalizeAssistantJob = useCallback(
    async (job: ImportJobRow | undefined) => {
      if (!job?.id) return
      try {
        await finalizeJob.mutateAsync({
          jobId: BigInt(String(job.id)),
          templateId: appliedTemplateId != null ? BigInt(appliedTemplateId) : null,
          metadata: {
            ai_assisted: true,
            column_mapping: mapping,
            ...(bundleActive ? { line_mapping: lineMapping, bundle_key: importBundle?.key } : {}),
            template_id: appliedTemplateId,
            file_name: fileName,
            target_entity: targetEntity,
            ...(isRetrySession ? { import_retry: true } : {}),
          },
        })
      } catch {
        // Non-blocking: import already succeeded; metadata is best-effort.
      }
    },
    [appliedTemplateId, bundleActive, fileName, finalizeJob, importBundle?.key, isRetrySession, lineMapping, mapping, targetEntity],
  )

  useEffect(() => {
    if (step !== "done" || !trackJobs) return
    void jobsQuery.refetch()
    void errorsQuery.refetch()
  }, [step, trackJobs, jobsQuery.refetch, errorsQuery.refetch])

  useEffect(() => {
    if (step !== "done" || !importCompletedRef.current || !submittedJob?.id) return
    if (submittedJob.status !== "success" && submittedJob.status !== "partial") return
    const jobId = String(submittedJob.id)
    if (finalizedJobIdRef.current === jobId) return
    finalizedJobIdRef.current = jobId
    void finalizeAssistantJob(submittedJob)
  }, [step, submittedJob, finalizeAssistantJob])

  const handleRollbackJob = useCallback(
    async (job: ImportJobRow) => {
      if (!sourceReadyRef.current || importBusy || !job.id) return
      const jobId = String(job.id)
      setRollingBackJobId(jobId)
      setError(null)
      try {
        const id = parseStrictU64(job.id)
        if (!id) throw new Error(t("common.importAssistant.jobNotFound"))
        await rollbackJob.mutateAsync(id)
      } catch (e) {
        setError(e instanceof Error ? e.message : t("common.importAssistant.rollbackFailed"))
      } finally {
        setRollingBackJobId(null)
      }
    },
    [importBusy, rollbackJob, t],
  )

  const handleFileChange = async (file: File | undefined) => {
    if (!file || !sourceReadyRef.current || importBusy || isReading || analyze.isPending || submissionStartedRef.current) return
    const sourceEpoch = sourceEpochRef.current
    setError(null)
    setPreviewResult(null)
    setLineChoices(undefined)
    setAnalysis(null)
    setIsReading(true)

    try {
      const text = await file.text()
      if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) return
      const parsed = parseCsvText(text)
      const report = assertCsvSafeForAi(parsed.headers, parsed.rows)
      setFileName(file.name)
      setCsvText(text)
      setHeaders(parsed.headers)
      setRows(parsed.rows)
      setSafety(report)
    } catch (e) {
      if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) return
      setError(e instanceof Error ? e.message : String(e))
      setFileName("")
      setCsvText("")
      setHeaders([])
      setRows([])
      setSafety(null)
    } finally {
      setIsReading(false)
    }
  }

  useEffect(() => {
    if (!open || !initialRetry) return
    setFileName(initialRetry.fileName)
    setHeaders(initialRetry.headers)
    setRows(initialRetry.rows)
    setMapping(initialRetry.mapping)
    setLineMapping(initialRetry.lineMapping ?? {})
    setAppliedTemplateId(initialRetry.appliedTemplateId ?? null)
    setIsRetrySession(true)
    setStep("map")
    setAnalysis({
      target_entity: targetEntity,
      mappings: Object.entries(initialRetry.mapping).map(([source_column, target_field]) => ({
        source_column,
        target_field,
        confidence: 1,
        required: false,
      })),
      unmapped_source_columns: [],
      unmapped_target_fields: [],
      metadata_suggestions: [],
      structure: {
        column_count: initialRetry.headers.length,
        sample_row_count: initialRetry.rows.length,
        duplicate_headers: [],
        empty_columns: [],
        delimiter_hint: ",",
      },
      safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
      warnings: [],
      bundle: initialRetry.lineMapping
        ? {
            key: importBundle?.key ?? "sale_order_bundle",
            line_entity: importBundle?.lineEntity ?? "sale_order_line",
            line_mappings: Object.entries(initialRetry.lineMapping).map(
              ([source_column, target_field]) => ({
                source_column,
                target_field,
                confidence: 1,
                required: false,
              }),
            ),
            line_unmapped_target_fields: [],
            suggested_parent_link_source: null,
          }
        : null,
    })
  }, [open, initialRetry, importBundle?.key, importBundle?.lineEntity, targetEntity])

  const runAnalyze = async () => {
    if (!sourceReadyRef.current || importBusy || isReading || submissionStartedRef.current || analyze.isPending) return
    const sourceEpoch = sourceEpochRef.current
    setError(null)
    setPreviewResult(null)
    setAppliedTemplateId(null)
    try {
      const templateMatches = importMappingTemplateMatchesHeaders(selectedTemplate, headers)
      const priorMappings = templateMatches ? priorMappingsFromTemplate(selectedTemplate) : undefined
      const result = await analyze.mutateAsync({
        targetEntity,
        headers,
        sampleRows: rows.slice(0, 50),
        csvText,
        ...(priorMappings ? { priorMappings } : {}),
        ...(importBundle ? { bundleKey: importBundle.key } : {}),
      })
      if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) return
      if (priorMappings) setAppliedTemplateId(selectedTemplateId)
      if (selectedTemplate && !templateMatches) setError(t("settings.import.templateLayoutChanged"))
      setAnalysis(result)
      setLineChoices(undefined)
      setMapping(mappingRecordFromAnalysis(result, priorMappings))
      setLineMapping(mappingRecordFromLineBundle(result))
      setStep("map")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSaveTemplate = async () => {
    if (needsChoice) return
    if (!sourceReadyRef.current || importBusy || submissionStartedRef.current) return
    setError(null)
    try {
      await saveTemplate.mutateAsync({
        name: templateSaveName.trim(),
        tableName: targetEntity,
        mapping,
        headers,
      })
      setTemplateSaveName("")
      void templatesQuery.refetch()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleDeleteTemplate = async () => {
    if (!sourceReadyRef.current || importBusy || submissionStartedRef.current || !selectedTemplateId) return
    setError(null)
    try {
      await deleteTemplate.mutateAsync(BigInt(selectedTemplateId))
      setSelectedTemplateId(null)
      setAppliedTemplateId(null)
      void templatesQuery.refetch()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const runPreview = async () => {
    if (needsChoice || !analysis) return
    if (!sourceReadyRef.current || importBusy || submissionStartedRef.current || preview.isPending) return
    const sourceEpoch = sourceEpochRef.current
    setError(null)
    try {
      const result = await preview.mutateAsync({
        targetEntity,
        headers,
        rows,
        mapping,
        maxRows: 25,
      })
      if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) return
      if (result.mapping_choices?.length) {
        setAnalysis({ ...analysis, mapping_choices: result.mapping_choices })
        setMapping(reviewImportMapping(mapping, result.mapping_choices))
        setPreviewResult(null)
        setLinePreviewResult(null)
        return
      }
      if (bundleActive && lineAnalysis && Object.keys(lineMapping).length > 0) {
        const lineResult = await preview.mutateAsync({
          targetEntity: lineAnalysis.target_entity,
          headers,
          rows,
          mapping: lineMapping,
          maxRows: 25,
        })
        if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) return
        if (lineResult.mapping_choices?.length) {
          setLineChoices(lineResult.mapping_choices)
          setLineMapping(reviewImportMapping(lineMapping, lineResult.mapping_choices))
          setLinePreviewResult(null)
          setPreviewResult(null)
          return
        }
        setLinePreviewResult(lineResult)
      } else {
        setLinePreviewResult(null)
      }
      setPreviewResult(result)
      setStep("preview")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const runImport = async () => {
    if (!sourceReadyRef.current || importBusy || submissionStartedRef.current || !canImport) return
    setError(null)
    setIsSubmitting(true)
    const sourceEpoch = sourceEpochRef.current
    const markSubmitted = () => {
      submissionStartedRef.current = true
      setSubmissionStarted(true)
    }
    const requireReady = () => {
      if (!sourceReadyRef.current || sourceEpoch !== sourceEpochRef.current) throw new Error(t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))
    }
    const readJobs = async () => {
      const { data } = await jobsQuery.refetch({ throwOnError: true })
      if (!data) throw new Error(t("common.recordsUnavailable"))
      return data
    }
    const submitLegacy = async (
      table: string,
      csv: string,
      dispatch: ImportAssistantWizardProps["onImport"],
    ) => {
      const [before, digest] = await Promise.all([readJobs(), sha256Hex(csv)])
      requireReady()
      markSubmitted()
      await dispatch(csv)
      const job = resolveAssistantImportJob(before, await readJobs(), orgId, table, digest)
      if (!job) throw new Error(t("common.csvImportDialog.manualResultNotice"))
      return job
    }
    try {
      if (bundleActive && importBundle && onImportLines && Object.keys(lineMapping).length > 0) {
        const linkColumn =
          detectParentLinkSourceColumn(headers, mapping, importBundle) ??
          analysis?.bundle?.suggested_parent_link_source ??
          undefined
        if (!linkColumn) {
          throw new Error(t("common.importAssistant.bundleLinkRequired"))
        }
        const split = splitImportBundleCsv({
          headers,
          rows,
          parentMapping: mapping,
          lineMapping,
          parentLinkSourceColumn: linkColumn,
        })
        const parentCsv = buildBundleParentCsv(split.parentHeaders, split.parentRows, mapping)
        const parent = await submitLegacy(jobTable, parentCsv, onImport)
        setReceipt(parent)
        if (parent.status !== "success") return
        requireReady()
        const orderIdByRef = resolveOrderIds
          ? await resolveOrderIds(split.parentLinkValues)
          : new Map<string, string>()
        requireReady()
        const lineCsv = buildBundleLineCsv(
          headers,
          split.lineRows,
          lineMapping,
          orderIdByRef,
          importBundle,
          { requireAllParentReferences: true },
        )
        if (lineCsv.trim().split("\n").length > 1) {
          const lines = await submitLegacy(importBundle.lineEntity, lineCsv, onImportLines)
          setLineReceipt(lines)
          if (lines.status !== "success") return
        }
      } else {
        const canonical = buildCanonicalCsv(headers, rows, mapping)
        if (jobTable === "contact") {
          requireReady()
          markSubmitted()
          const result = await onImport(canonical)
          if (!result) throw new Error(t("common.csvImportDialog.manualResultNotice"))
          setReceipt(result)
        } else {
          const result = await submitLegacy(jobTable, canonical, onImport)
          setReceipt(result)
          if (result.status === "failed") return
        }
      }
      importCompletedRef.current = true
      onSuccess?.({ fileName, rowCount: rows.length, mapping })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (submissionStartedRef.current) {
        setTrackJobs(true)
        setStep("done")
      }
      setIsSubmitting(false)
    }
  }

  const handleRetryFailedRows = () => {
    if (!sourceReadyRef.current || importBusy || !failedRowNumbers.length) return
    const filtered = filterRowsForRetry(headers, rows, failedRowNumbers)
    setRows(filtered.rows)
    setFileName(buildRetryFileName(fileName))
    setPreviewResult(null)
    setLinePreviewResult(null)
    setIsRetrySession(true)
    setTrackJobs(false)
    setReceipt(null)
    setLineReceipt(null)
    finalizedJobIdRef.current = null
    submissionStartedRef.current = false
    importCompletedRef.current = false
    setSubmissionStarted(false)
    setStep("map")
  }

  const previewErrors = previewResult?.validation_errors.filter((item) => item.severity === "error") ?? []
  const linePreviewErrors =
    linePreviewResult?.validation_errors.filter((item) => item.severity === "error") ?? []
  const canImport =
    !needsChoice &&
    sourceReady && !submissionStarted &&
    previewResult != null &&
    previewErrors.length === 0 &&
    linePreviewErrors.length === 0 &&
    !importBusy &&
    !preview.isPending

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!importBusy && !isReading) onOpenChange(next) }}>
      <ErpModalContent size="review">
        <ErpModalHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("common.importAssistant.description")}</DialogDescription>
        </ErpModalHeader>

        <ErpModalBody>
          <ModuleDataNotice state={sourceState} />
          {sourceState?.status === "loading" ? (
            step === "upload" && !fileName ? <DialogSkeleton /> :
              <p role="status" className="text-sm text-muted-foreground">{t("common.loading", { defaultValue: "Loading…" })}</p>
          ) : null}
          <div className="flex min-w-0 flex-wrap gap-2 text-xs text-muted-foreground [&>[data-slot=badge]]:h-auto [&>[data-slot=badge]]:min-h-5 [&>[data-slot=badge]]:max-w-full [&>[data-slot=badge]]:whitespace-normal [&>[data-slot=badge]]:[overflow-wrap:anywhere]">
            <Badge variant={step === "upload" ? "default" : "outline"}>
              1. {t("common.importAssistant.stepUpload")}
            </Badge>
            <Badge variant={step === "map" ? "default" : "outline"}>
              2. {t("common.importAssistant.stepMap")}
            </Badge>
            <Badge variant={step === "preview" ? "default" : "outline"}>
              3. {t("common.importAssistant.stepPreview")}
            </Badge>
            <Badge variant={step === "done" ? "default" : "outline"}>
              4. {t("common.importAssistant.stepDone")}
            </Badge>
          </div>

          {error && (step !== "upload" || !sourceReady) ? (
            <div role="alert" className="flex items-start gap-2 rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-(--panel-padding) py-(--item-padding) text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {isRetrySession && step !== "done" ? (
            <div className="rounded-(--panel-radius) border border-warning/30 bg-warning/10 p-(--panel-padding) text-sm text-warning">
              {t("common.importAssistant.retrySessionHint", { count: rows.length })}
            </div>
          ) : null}

          {step === "upload" && sourceReady ? (
            <div className="space-y-(--section-gap)">
              <div className="space-y-2">
                <Label htmlFor="import-assistant-file">{t("common.csvImport.fileLabel")}</Label>
                <FileUploadField
                  id="import-assistant-file"
                  accept=".csv,text/csv,text/plain"
                  aria-label={t("common.csvImport.fileLabel")}
                  chooseLabel={t("common.form.file.choose", { defaultValue: "Choose file" })}
                  hint={t("common.importAssistant.uploadHint")}
                  onSelect={([file]) => void handleFileChange(file)}
                  files={fileName ? [{ id: "source", name: fileName }] : undefined}
                  disabled={isReading || analyze.isPending || importBusy}
                  status={isReading ? t("common.loading", { defaultValue: "Loading…" }) : undefined}
                  error={error ?? undefined}
                />
              </div>
              {fileName ? (
                <div className="text-sm">
                  <p className="text-muted-foreground">
                    {t("common.importAssistant.structureSummary", {
                      columns: headers.length,
                      rows: rows.length,
                    })}
                  </p>
                  {safety?.isSafeForAi ? (
                    <p className="mt-2 flex items-center gap-1 text-success">
                      <CheckCircle2 className="h-4 w-4" />
                      {t("common.importAssistant.safetyPassed")}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {entityTemplates.length > 0 || templatesQuery.isLoading ? (
                <ImportTemplateControls
                  templates={entityTemplates}
                  selectedTemplateId={selectedTemplateId}
                  onSelectedTemplateChange={setSelectedTemplateId}
                  saveName={templateSaveName}
                  onSaveNameChange={setTemplateSaveName}
                  onSaveTemplate={() => void handleSaveTemplate()}
                  onDeleteTemplate={() => void handleDeleteTemplate()}
                  isSaving={saveTemplate.isPending}
                  isDeleting={deleteTemplate.isPending}
                  showLoad
                  showSave={false}
                />
              ) : null}
            </div>
          ) : null}

          {step === "map" && analysis && sourceReady ? (
            <div className="space-y-(--section-gap)">
              {bundleActive ? (
                <p className="text-sm text-muted-foreground">
                  {t("common.importAssistant.bundleModeHint")}
                </p>
              ) : null}
              <ImportMappingTable
                headers={analysis.mapping_choices?.length || !parentHeaders.length ? headers : parentHeaders}
                analysis={analysis}
                mapping={mapping}
                onMappingChange={setMapping}
                disabled={preview.isPending}
              />
              {bundleActive && lineAnalysis ? (
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t("common.importAssistant.lineMappingTitle")}</p>
                  <ImportMappingTable
                    headers={lineChoices?.length || !lineHeaders.length ? headers : lineHeaders}
                    analysis={lineAnalysis}
                    mapping={lineMapping}
                    onMappingChange={setLineMapping}
                    disabled={preview.isPending}
                    viewportLabel={t("common.importAssistant.lineMappingTitle")}
                  />
                </div>
              ) : null}
              <ImportTemplateControls
                templates={entityTemplates}
                selectedTemplateId={selectedTemplateId}
                onSelectedTemplateChange={setSelectedTemplateId}
                saveName={templateSaveName}
                onSaveNameChange={setTemplateSaveName}
                onSaveTemplate={() => void handleSaveTemplate()}
                onDeleteTemplate={() => void handleDeleteTemplate()}
                disableSave={needsChoice || preview.isPending}
                isSaving={saveTemplate.isPending}
                isDeleting={deleteTemplate.isPending}
                showLoad={false}
                showSave
              />
            </div>
          ) : null}

          {step === "preview" && previewResult && showDraft ? (
            <div className="space-y-(--section-gap)">
              <ImportPreviewGrid preview={previewResult} />
              {linePreviewResult ? (
                <div className="space-y-2">
                  <p className="text-sm font-medium">{t("common.importAssistant.linePreviewTitle")}</p>
                  <ImportPreviewGrid preview={linePreviewResult} viewportLabel={t("common.importAssistant.linePreviewTitle")} />
                </div>
              ) : null}
            </div>
          ) : null}

          {step === "done" ? (
            <div className="space-y-(--section-gap)">
              {submittedJob && receipt ? (
                <a className="text-sm text-primary underline" href={receipt.href} data-testid="submitted-import-job">
                  {t("common.importAssistant.jobStatusTitle")} #{receipt.id}
                </a>
              ) : null}
              <ImportJobStatusPanel
                job={submittedJob}
                errors={(errorsQuery.data ?? []) as ImportJobErrorRow[]}
                isLoading={jobsQuery.isLoading || String(submittedJob?.status ?? "") === "pending"}
                fileName={fileName}
                onRetryFailedRows={sourceReady ? handleRetryFailedRows : undefined}
                retryRowCount={failedRowNumbers.length}
                onRollback={
                  sourceReady && submittedJob ? () => void handleRollbackJob(submittedJob) : undefined
                }
                isRollbackPending={
                  rollingBackJobId != null &&
                  rollingBackJobId === String(submittedJob?.id ?? "")
                }
              />
              {lineReceipt ? (
                <>
                  {submittedLines ? (
                    <a className="block text-sm text-primary underline" href={lineReceipt.href} data-testid="submitted-import-lines">
                      {t("sales.orderLines.title")} #{lineReceipt.id}
                    </a>
                  ) : null}
                  <ImportJobStatusPanel
                    job={submittedLines}
                    errors={(errorsQuery.data ?? []) as ImportJobErrorRow[]}
                    isLoading={jobsQuery.isLoading}
                  />
                </>
              ) : null}
              <ImportJobHistoryPanel
                jobs={entityJobs}
                rollingBackJobId={rollingBackJobId}
                onRollback={sourceReady ? (job) => void handleRollbackJob(job) : undefined}
              />
            </div>
          ) : null}
        </ErpModalBody>

        <ErpModalFooter className="sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {t("common.importAssistant.targetEntity")}: <code>{targetEntity}</code>
            {bundleActive ? (
              <>
                {" · "}
                {t("common.importAssistant.bundleActive")}
              </>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap gap-2">
            {step !== "upload" && step !== "done" ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(step === "preview" ? "map" : "upload")}
                disabled={!sourceReady || submissionStarted || analyze.isPending || preview.isPending || importBusy}
              >
                {t("common.back")}
              </Button>
            ) : null}

            {step === "upload" ? (
              <Button
                type="button"
                onClick={() => void runAnalyze()}
                disabled={!sourceReady || importBusy || isReading || !csvText || analyze.isPending || !!error}
              >
                {analyze.isPending ? (
                  <>
                    <Spinner aria-hidden="true" className="mr-2" />
                    {t("common.importAssistant.analyzing")}
                  </>
                ) : (
                  t("common.importAssistant.analyze")
                )}
              </Button>
            ) : null}

            {step === "map" ? (
              <Button type="button" onClick={() => void runPreview()} disabled={!sourceReady || importBusy || needsChoice || preview.isPending}>
                {preview.isPending ? (
                  <>
                    <Spinner aria-hidden="true" className="mr-2" />
                    {t("common.importAssistant.previewing")}
                  </>
                ) : (
                  t("common.importAssistant.preview")
                )}
              </Button>
            ) : null}

            {step === "preview" ? (
              <Button type="button" onClick={() => void runImport()} disabled={!canImport}>
                {importBusy ? (
                  <>
                    <Spinner aria-hidden="true" className="mr-2" />
                    {t("common.csvImport.submit")}
                  </>
                ) : (
                  t("common.importAssistant.confirmImport")
                )}
              </Button>
            ) : null}

            {step === "done" ? (
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t("common.close")}
              </Button>
            ) : null}
          </div>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}
