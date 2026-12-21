"use client"

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { assertCsvSafeForAi, parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { reviewImportMapping } from "@lumiere/erp-shared/csv-import-transform"
import type { CsvImportRequest } from "@lumiere/query-hooks/hooks/csv-import-request"
import type {
  ImportAnalyzeResponse,
  ImportPreviewResponse,
  useAnalyzeImportMapping,
  usePreviewImportMapping,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"
import {
  importMappingTemplateMatchesHeaders,
  type ImportMappingTemplateRow,
} from "@lumiere/query-hooks/hooks/import-mapping-templates"
import { mappingRecordFromAnalysis, priorMappingsFromTemplate, selectedTemplateRow } from "@lumiere/ui"
import { apiFetch } from "@/lib/api-fetch"
import { phCapture } from "@/lib/posthog-browser"
import {
  filterMappingForHeaders,
  inspectImportFile,
  type CsvSourceDelimiter,
  type SelectedWorksheet,
  type WorkbookWorksheetChoices,
} from "@/lib/import-spreadsheet-file"
import { previewAllImportRows } from "@/lib/import-preview-batches"
import type { ImportEntityOption } from "@/lib/import-entities"
import type { reduceImportSourceAdmission } from "../import-source-admission"
import { gatewayPriceMapping, guidedPriceAnalysis, nativePriceMapping } from "../guided-product-mapping"
import { standardImportMapping, trackedImportEntity } from "../guided-import-request"
import { previewPreparedProducts, type ProductImportReference } from "../prepared-product-preview"
import { productPreviewDigest } from "../reviewed-product-import"
import { previewPreparedLocations } from "../prepared-location-preview"
import { previewPreparedContacts } from "../prepared-contact-preview"
import { reviewDatasetFromCsv } from "../import-review-model"
import { resetHistoryQueries } from "../history-data"
import type { PendingWorkbookReview } from "../sales-workbook-formula-review"
import type { WorkbookRevisionProposal } from "../guided-import-workbook"
import type { WizardStep } from "./helpers"

export interface UseGuidedImportPreparationParams {
  organizationId: number
  companyId: number
  actor: string
  sourceScopeKey: string
  targetEntity: string
  entityOption: ImportEntityOption
  csvDelimiter: CsvSourceDelimiter | "auto"
  csvText: string
  headers: string[]
  rows: string[][]
  sourceFileName: string
  analysis: ImportAnalyzeResponse | null
  mapping: Record<string, string>
  needsChoice: boolean
  preparedPreview: boolean
  previewResult: ImportPreviewResponse | null
  customColumns: readonly { header: string; key: string; index: number }[]
  entityTemplates: ImportMappingTemplateRow[]
  selectedTemplate: ImportMappingTemplateRow | undefined
  selectedTemplateId: string | null
  reviewBatch: string | undefined
  companiesData: readonly { id: unknown; currencyId?: unknown }[] | undefined
  workbookProposal: WorkbookRevisionProposal | null
  analyze: ReturnType<typeof useAnalyzeImportMapping>
  preview: ReturnType<typeof usePreviewImportMapping>
  importRequestRef: MutableRefObject<CsvImportRequest | null>
  currentWork: MutableRefObject<{ busy: boolean; dirty: boolean; importedJobId: string | null }>
  readingFileRef: MutableRefObject<boolean>
  submitting: MutableRefObject<boolean>
  mounted: MutableRefObject<boolean>
  reviewTask: MutableRefObject<string | undefined>
  dispatchSourceAdmission: Dispatch<Parameters<typeof reduceImportSourceAdmission>[1]>
  resetFlow: () => boolean
  validateCustomMapping: () => Promise<void>
  setReadingFile: Dispatch<SetStateAction<boolean>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string | null>>
  setStatus: Dispatch<SetStateAction<string | null>>
  setStep: Dispatch<SetStateAction<WizardStep>>
  setCsvText: Dispatch<SetStateAction<string>>
  setHeaders: Dispatch<SetStateAction<string[]>>
  setRows: Dispatch<SetStateAction<string[][]>>
  setSourceFileName: Dispatch<SetStateAction<string>>
  setSourceFormat: Dispatch<SetStateAction<"csv" | "xlsx" | "xlsm">>
  setSourceSheetName: Dispatch<SetStateAction<string | undefined>>
  setSourceSha256: Dispatch<SetStateAction<string | undefined>>
  setSourceDelimiter: Dispatch<SetStateAction<CsvSourceDelimiter | undefined>>
  setWorksheetChoices: Dispatch<SetStateAction<(WorkbookWorksheetChoices & { file: File }) | null>>
  setPendingWorkbook: Dispatch<SetStateAction<PendingWorkbookReview | null>>
  setSelectedTemplateId: Dispatch<SetStateAction<string | null>>
  setAppliedTemplateId: Dispatch<SetStateAction<string | null>>
  setAnalysis: Dispatch<SetStateAction<ImportAnalyzeResponse | null>>
  setMapping: Dispatch<SetStateAction<Record<string, string>>>
  setPreviewResult: Dispatch<SetStateAction<ImportPreviewResponse | null>>
  setPreparedPreview: Dispatch<SetStateAction<boolean>>
  setConfirmImportWithErrors: Dispatch<SetStateAction<boolean>>
  setProductDigest: Dispatch<SetStateAction<string | undefined>>
  onReviewSaved?: (id: string) => void
}

export function useGuidedImportPreparation(params: UseGuidedImportPreparationParams) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const {
    organizationId, companyId, actor, sourceScopeKey, targetEntity, entityOption, csvDelimiter,
    csvText, headers, rows, sourceFileName, analysis, mapping, needsChoice, preparedPreview,
    previewResult, customColumns, entityTemplates, selectedTemplate, selectedTemplateId,
    reviewBatch, companiesData, workbookProposal, analyze, preview, importRequestRef, currentWork,
    readingFileRef, submitting, mounted, reviewTask, dispatchSourceAdmission, resetFlow,
    validateCustomMapping, setReadingFile, setBusy, setError, setStatus, setStep, setCsvText,
    setHeaders, setRows, setSourceFileName, setSourceFormat, setSourceSheetName, setSourceSha256,
    setSourceDelimiter, setWorksheetChoices, setPendingWorkbook, setSelectedTemplateId,
    setAppliedTemplateId, setAnalysis, setMapping, setPreviewResult, setPreparedPreview,
    setConfirmImportWithErrors, setProductDigest, onReviewSaved,
  } = params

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
          setCsvText(""); setHeaders([]); setRows([]); setSourceFileName(""); setSourceSheetName(undefined)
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
        setCsvText(""); setHeaders([]); setRows([]); setSourceFileName(""); setSourceSheetName(undefined)
      } finally {
        readingFileRef.current = false
        if (mounted.current) setReadingFile(false)
      }
    },
    [
      companyId, csvDelimiter, currentWork, dispatchSourceAdmission, importRequestRef, mounted,
      readingFileRef, resetFlow, selectedTemplateId, setCsvText, setError, setHeaders,
      setPendingWorkbook, setReadingFile, setRows, setSelectedTemplateId, setSourceDelimiter,
      setSourceFileName, setSourceFormat, setSourceSha256, setSourceSheetName, setStep,
      setWorksheetChoices, sourceScopeKey, targetEntity, workbookProposal,
    ],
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
    [analysis, entityTemplates, headers, preparedPreview, setAppliedTemplateId, setConfirmImportWithErrors, setMapping, setPreviewResult, setStatus, setStep, t],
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
  }, [analyze, csvText, headers, rows, selectedTemplate, selectedTemplateId, setAnalysis, setAppliedTemplateId, setError, setMapping, setPreparedPreview, setPreviewResult, setStatus, setStep, targetEntity, t])

  const runPreparedPreview = async (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => {
    if (currentWork.current.busy || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError(null); setStatus(null); setConfirmImportWithErrors(false)
    try {
      const result = previewPreparedProducts({ csv: csvText, organizationId, categories, uoms })
      if (reviewTask.current && reviewBatch && !result.preview.validation_errors.length) {
        const currencyId = companiesData?.find(company => String(company.id) === String(companyId))?.currencyId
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
  }, [analysis, csvText, currentWork, customColumns, headers, mapping, mounted, needsChoice, preview, rows, setAnalysis, setBusy, setConfirmImportWithErrors, setError, setMapping, setPreviewResult, setStatus, setStep, targetEntity, validateCustomMapping])

  const saveForReview = async () => {
    if (!companyId || !previewResult || currentWork.current.busy || submitting.current || !mounted.current) return
    submitting.current = true
    setBusy(true); setError(null)
    try {
      const dataset = await reviewDatasetFromCsv({
        companyId,
        title: sourceFileName || entityOption.label,
        targetEntity: trackedImportEntity(targetEntity),
        fileName: sourceFileName || "source.csv",
        csv: csvText,
        headers,
        rows,
        mapping,
        requiredFields: analysis?.mappings.filter(item => item.required).map(item => item.target_field) ?? [],
        issues: previewResult.validation_errors,
      })
      if (!mounted.current) return
      const response = await apiFetch("/api/import-reviews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ companyId, dataset }) })
      const result = await response.json()
      if (!mounted.current) return
      if (!response.ok || typeof result.id !== "string") throw new Error(result.error ?? "Source review could not be saved.")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["import-reviews", organizationId, companyId] }),
        resetHistoryQueries(queryClient, { organizationId, companyId, actorIdentity: actor }),
      ])
      if (!mounted.current) return
      onReviewSaved?.(result.id)
      resetFlow(); setCsvText(""); setHeaders([]); setRows([]); setSourceFileName("")
      setStatus(t("settings.importReview.saved", { defaultValue: "Saved as a source draft. Review the uncertain rows below." }))
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  return {
    onFile,
    applyTemplateMapping,
    runAnalyze,
    runPreparedPreview,
    runPreparedLocationPreview,
    runPreparedContactPreview,
    runPreview,
    saveForReview,
  }
}
