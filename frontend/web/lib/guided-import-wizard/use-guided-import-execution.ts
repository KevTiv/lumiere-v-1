"use client"

import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react"
import type { QueryClient } from "@tanstack/react-query"
import type { TFunction } from "i18next"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import {
  csvImportInvalidatesQuery,
  fetchCsvImportReceipt,
  type CsvImportReceipt,
  type CsvImportRequest,
} from "@lumiere/query-hooks/hooks/csv-import-request"
import type { useTrackedCsvImport } from "@lumiere/query-hooks/hooks/tracked-csv-import"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import type { useFinalizeImportAssistantJob } from "@lumiere/query-hooks/hooks/import-mapping-templates"
import { apiFetch } from "@/lib/api-fetch"
import { phCapture } from "@/lib/posthog-browser"
import { WIZARD_IMPORT_ENTITIES } from "@/lib/import-entities"
import type { reduceImportSourceAdmission } from "../import-source-admission"
import { trackedImportEntity } from "../guided-import-request"
import {
  importRecoveryKey,
  readImportRecovery,
  retainImportRequest,
  type ImportRecoveryScope,
} from "../guided-import-recovery"
import type { WizardStep } from "./helpers"

export function useImportRecoveryRestore(params: {
  recoveryScope: ImportRecoveryScope
  t: TFunction
  importRequestRef: MutableRefObject<CsvImportRequest | null>
  dispatchSourceAdmission: Dispatch<Parameters<typeof reduceImportSourceAdmission>[1]>
  setImportRequest: Dispatch<SetStateAction<CsvImportRequest | null>>
  setWizardKey: Dispatch<SetStateAction<string>>
  setCsvText: Dispatch<SetStateAction<string>>
  setHeaders: Dispatch<SetStateAction<string[]>>
  setRows: Dispatch<SetStateAction<string[][]>>
  setSourceFileName: Dispatch<SetStateAction<string>>
  setStep: Dispatch<SetStateAction<WizardStep>>
  setStatus: Dispatch<SetStateAction<string | null>>
  setRecoveryReady: Dispatch<SetStateAction<boolean>>
  setRecoveryError: Dispatch<SetStateAction<string | null>>
}) {
  const {
    recoveryScope, t, importRequestRef, dispatchSourceAdmission, setImportRequest, setWizardKey,
    setCsvText, setHeaders, setRows, setSourceFileName, setStep, setStatus, setRecoveryReady,
    setRecoveryError,
  } = params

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
  }, [
    dispatchSourceAdmission, importRequestRef, recoveryScope, setCsvText, setHeaders,
    setImportRequest, setRecoveryError, setRecoveryReady, setRows, setSourceFileName,
    setStatus, setStep, setWizardKey, t,
  ])
}

export async function executeTrackedCsvImport(params: {
  request: CsvImportRequest
  lookupOnly: boolean
  recoveryScope: ImportRecoveryScope
  targetEntity: string
  appliedTemplateId: string | null
  sourceFileName: string
  sourceFormat: "csv" | "xlsx" | "xlsm"
  sourceSheetName: string | undefined
  rowsLength: number
  previewResult: ImportPreviewResponse | null
  previewErrorsCount: number
  duplicatesSkipped: number
  mapping: Record<string, string>
  t: TFunction
  queryClient: QueryClient
  trackedImport: ReturnType<typeof useTrackedCsvImport>
  finalizeImport: ReturnType<typeof useFinalizeImportAssistantJob>
  refetchJobs: () => Promise<unknown>
  refetchErrors: () => Promise<unknown>
  mounted: MutableRefObject<boolean>
  importRequestRef: MutableRefObject<CsvImportRequest | null>
  setImportRequest: Dispatch<SetStateAction<CsvImportRequest | null>>
  setStep: Dispatch<SetStateAction<WizardStep>>
  setImportedJobId: Dispatch<SetStateAction<string | null>>
  setLatestReceipt: Dispatch<SetStateAction<CsvImportReceipt | null>>
  setStatus: Dispatch<SetStateAction<string | null>>
  setError: Dispatch<SetStateAction<string | null>>
}) {
  const {
    request, lookupOnly, recoveryScope, targetEntity, appliedTemplateId, sourceFileName,
    sourceFormat, sourceSheetName, rowsLength, previewResult, previewErrorsCount,
    duplicatesSkipped, mapping, t, queryClient, trackedImport, finalizeImport,
    refetchJobs, refetchErrors, mounted, importRequestRef, setImportRequest, setStep,
    setImportedJobId, setLatestReceipt, setStatus, setError,
  } = params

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

  if (!["success", "partial"].includes(importJson.status)) {
    await refetchJobs()
    return
  }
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
          source_rows: rowsLength,
          previewed_rows: previewResult.rows.length,
          preview_errors: previewErrorsCount,
          preview_warnings: previewResult.warnings.length,
          duplicates_skipped: duplicatesSkipped,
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
        { message: finalizeError instanceof Error ? finalizeError.message : String(finalizeError) },
      ),
    )
  }
  if (!mounted.current) return
  await Promise.all([refetchJobs(), refetchErrors()])
  if (!mounted.current) return
  phCapture("ai_import_completed", {
    entity: targetEntity,
    rows_imported: importJson.rowsImported ?? 0,
    ai_mapped: true,
    duplicates_skipped: duplicatesSkipped,
    template_id: appliedTemplateId,
  })
}
