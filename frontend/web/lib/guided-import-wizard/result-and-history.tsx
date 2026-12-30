"use client"

import { useId } from "react"
import Link from "next/link"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { ImportJobStatusPanel } from "@lumiere/ui"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { useTranslation } from "@lumiere/i18n"
import type { CsvImportReceipt } from "@lumiere/query-hooks/hooks/csv-import-request"
import type { ImportJobErrorRow, ImportJobRow } from "@lumiere/query-hooks/hooks/import-jobs"
import { Button } from "@/components/ui/button"
import { REVIEW_TARGETS } from "../import-review-model"
import { trackedImportEntity } from "../guided-import-request"
import { SubmittedImportLinks } from "../submitted-import-links"
import type { ProductImportReference } from "../prepared-product-preview"
import { PreparedProductPreviewButton } from "./mapping-and-preview-step"
import { importJobCount, type WizardStep } from "./helpers"

export interface GuidedImportActionBarProps {
  orgId: bigint
  companyId: number
  step: WizardStep
  targetEntity: string
  hasCsvText: boolean
  rowCount: number
  busy: boolean
  analyzePending: boolean
  operationBusy: boolean
  hasImportRequest: boolean
  hasImportedJobId: boolean
  reviewedProducts: boolean
  isWorkbookMode: boolean
  workbookChoice: string
  hasWorkbookProposal: boolean
  hasWorkbookReceipt: boolean
  hasLinkedWorkbook: boolean
  hasSourceAdmissionId: boolean
  hasWorkbookRowKey: boolean
  hasWorkbookIssues: boolean
  needsChoice: boolean
  hasReviewBatch: boolean
  duplicateBlock: string | null
  previewNeedsCorrection: boolean
  preparedPreview: boolean
  previewErrorsCount: number
  recoveryError: string | null
  error: string | null
  status: string | null
  onPreparedPreview: (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => void
  onPreparedLocationPreview: () => void
  onPreparedContactPreview: () => void
  onCheckImportResult: () => void
  onRunImport: () => void
  onRunAnalyze: () => void
  onRunPreview: () => void
  onReviewWorkbook: () => void
  onSaveForReview: () => void
  onEditMapping: () => void
  onResetFlow: () => void
}

export function GuidedImportActionBar({
  orgId,
  companyId,
  step,
  targetEntity,
  hasCsvText,
  rowCount,
  busy,
  analyzePending,
  operationBusy,
  hasImportRequest,
  hasImportedJobId,
  reviewedProducts,
  isWorkbookMode,
  workbookChoice,
  hasWorkbookProposal,
  hasWorkbookReceipt,
  hasLinkedWorkbook,
  hasSourceAdmissionId,
  hasWorkbookRowKey,
  hasWorkbookIssues,
  needsChoice,
  hasReviewBatch,
  duplicateBlock,
  previewNeedsCorrection,
  preparedPreview,
  previewErrorsCount,
  recoveryError,
  error,
  status,
  onPreparedPreview,
  onPreparedLocationPreview,
  onPreparedContactPreview,
  onCheckImportResult,
  onRunImport,
  onRunAnalyze,
  onRunPreview,
  onReviewWorkbook,
  onSaveForReview,
  onEditMapping,
  onResetFlow,
}: GuidedImportActionBarProps) {
  const { t } = useTranslation()
  const preparedHintId = useId()
  const showPreparedProduct = step === "upload" && targetEntity === "product" && hasCsvText

  return (
    <>
      <div className={workspaceStyles.actions}>
        {showPreparedProduct ? <PreparedProductPreviewButton hintId={preparedHintId} organizationId={orgId} disabled={busy || analyzePending} onPreview={onPreparedPreview} /> : null}
        {step === "upload" && targetEntity === "stock_location" && hasCsvText ? <Button type="button" variant="outline" disabled={busy || analyzePending} onClick={onPreparedLocationPreview}>{t("settings.import.preparedLocations", { defaultValue: "Preview prepared location CSV" })}</Button> : null}
        {step === "upload" && targetEntity === "contact" && hasCsvText ? <Button type="button" variant="outline" disabled={operationBusy} onClick={onPreparedContactPreview}>{t("settings.import.preparedContacts", { defaultValue: "Preview prepared contact CSV" })}</Button> : null}
        {step === "import" && hasImportRequest && !hasImportedJobId ? <>
          <Button type="button" variant="outline" disabled={operationBusy} onClick={onCheckImportResult}>{t("settings.importReview.checkResult", { defaultValue: "Check import result" })}</Button>
          <Button type="button" variant="outline" disabled={operationBusy} onClick={onRunImport}>{t("settings.importReview.retrySame", { defaultValue: "Retry same submission" })}</Button>
        </> : null}
        {(step === "upload" || step === "analyze") && hasCsvText && !reviewedProducts && !(isWorkbookMode && workbookChoice !== "new") && !hasWorkbookProposal ? (
          <Button type="button" variant="secondary" disabled={operationBusy || !hasCsvText} onClick={onRunAnalyze}>
            {analyzePending ? t("settings.import.analyzing", "Analyzing…") : t("settings.import.analyze", "Analyze with AI")}
          </Button>
        ) : null}
        {step === "map" && !isWorkbookMode ? (
          <Button type="button" disabled={operationBusy || needsChoice} onClick={onRunPreview}>
            {t("settings.import.preview", "Preview import")}
          </Button>
        ) : null}
        {isWorkbookMode && !hasWorkbookProposal && !hasWorkbookReceipt &&
          (workbookChoice === "new" ? step === "map" || step === "preview" : hasLinkedWorkbook) ? (
          <Button type="button" disabled={operationBusy || (workbookChoice === "new" && needsChoice) || !hasSourceAdmissionId || !hasWorkbookRowKey || hasWorkbookIssues} onClick={onReviewWorkbook}>
            {t("settings.import.workbook.preview")}
          </Button>
        ) : null}
        {step === "preview" && !isWorkbookMode ? (
          <Button type="button" variant="outline" disabled={operationBusy || !companyId || hasReviewBatch || !REVIEW_TARGETS.has(trackedImportEntity(targetEntity)) || rowCount > 1000} onClick={onSaveForReview}>
            {t("settings.importReview.saveForReview", { defaultValue: "Save for review" })}
          </Button>
        ) : null}
        {step === "preview" && !isWorkbookMode ? (
          <Button type="button" disabled={operationBusy || !!duplicateBlock || previewNeedsCorrection || (preparedPreview && previewErrorsCount > 0)} onClick={onRunImport}>
            {t("settings.import.run", "Import")}
          </Button>
        ) : null}
        {step === "preview" && (targetEntity === "sale_order" || (targetEntity === "product" && !preparedPreview)) && !hasWorkbookProposal ? (
          <Button type="button" variant="outline" disabled={operationBusy} onClick={onEditMapping}>
            {t("settings.import.editMapping")}
          </Button>
        ) : null}
        {step !== "upload" ? (
          <Button type="button" variant="outline" disabled={operationBusy || hasWorkbookProposal || (hasImportRequest && !hasImportedJobId)} onClick={onResetFlow}>
            {t("settings.import.startOver", "Start over")}
          </Button>
        ) : null}
      </div>

      {showPreparedProduct && <p id={preparedHintId} className="text-xs text-muted-foreground">{t("settings.import.preparedProductsHint", { defaultValue: "Use exact CSV headers and explicit prices and units. No AI request is made. Uncertain rows can be saved for review." })}</p>}

      {recoveryError ? <p role="alert" className="text-sm text-destructive">{recoveryError}</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {status ? <p className="text-sm text-muted-foreground">{status}</p> : null}
    </>
  )
}

export function GuidedImportResultPanel({
  orgId,
  companyId,
  importedJobId,
  exactJobState,
  errorsState,
  activeJob,
  importErrorRows,
  sourceFileName,
  latestReceipt,
  canReviewRollback,
  rollbackPending,
  rollbackConfirmId,
  hasMoreErrors,
  isLoadingMoreErrors,
  onRollback,
  onCancelRollback,
  onLoadMoreErrors,
  onRefreshExactJob,
}: {
  orgId: bigint
  companyId: number
  importedJobId: string
  exactJobState: ModuleDataState
  errorsState: ModuleDataState
  activeJob: ImportJobRow | undefined
  importErrorRows: ImportJobErrorRow[]
  sourceFileName: string
  latestReceipt: CsvImportReceipt | null
  canReviewRollback: boolean
  rollbackPending: boolean
  rollbackConfirmId: string | null
  hasMoreErrors: boolean
  isLoadingMoreErrors: boolean
  onRollback: () => void
  onCancelRollback: () => void
  onLoadMoreErrors: () => void
  onRefreshExactJob: () => void
}) {
  const { t } = useTranslation()
  return (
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
            onRollback={canReviewRollback ? onRollback : undefined}
            isRollbackPending={rollbackPending}
            onLoadMoreErrors={errorsState.status === "ready" && hasMoreErrors ? onLoadMoreErrors : undefined}
            isLoadingMoreErrors={isLoadingMoreErrors}
          />
          {activeJob ? <SubmittedImportLinks key={activeJob.id} job={activeJob} organizationId={orgId} companyId={companyId} receipt={latestReceipt} /> : null}
          {activeJob && activeJob.status !== "rolled_back" && latestReceipt?.entity === "sale_order" && latestReceipt.records?.length && latestReceipt.jobId === importedJobId ? (
            <section className="space-y-2" data-testid="guided-import-saved-orders">
              <h4 className="text-sm font-semibold">{t("settings.import.savedOrders")}</h4>
              <ul className="max-h-52 space-y-1 overflow-y-auto rounded-(--panel-radius) border p-2 text-sm">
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
            <Button type="button" variant="outline" size="sm" onClick={onRefreshExactJob}>
              {t("common.refresh", "Refresh")}
            </Button>
          ) : null}
        </>
      ) : null}
      {rollbackConfirmId && canReviewRollback && String(activeJob?.id ?? "") === rollbackConfirmId ? (
        <div className="flex flex-wrap items-center gap-2 rounded-(--panel-radius) border border-destructive/35 p-(--panel-padding) text-sm">
          <span>
            {(activeJob?.tableName ?? activeJob?.table_name) === "product"
              ? t("settings.importJob.rollbackProducts", { defaultValue: "This deactivates the products created by this job. Other products stay unchanged." })
              : t("settings.import.rollbackConfirm", "Rollback removes every record created by this import. Confirm rollback?")}
          </span>
          <Button type="button" variant="destructive" size="sm" disabled={rollbackPending} onClick={onRollback}>
            {t("settings.import.confirmRollback", "Confirm rollback")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onCancelRollback}>
            {t("common.cancel", "Cancel")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function GuidedImportHistoryTable({
  historyState,
  entityJobs,
  isFetching,
  onRefresh,
  onReviewJob,
}: {
  historyState: ModuleDataState
  entityJobs: ImportJobRow[]
  isFetching: boolean
  onRefresh: () => void
  onReviewJob: (jobId: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2" data-testid="guided-import-history">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {t("settings.import.recentImports", "Recent imports for this entity")}
        </p>
        <Button type="button" variant="ghost" size="sm" disabled={isFetching} onClick={onRefresh}>
          {t("common.refresh", "Refresh")}
        </Button>
      </div>
      <ModuleDataNotice state={historyState} />
      {entityJobs.length > 0 ? (
        <div className="overflow-x-auto rounded-(--panel-radius) border text-xs">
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
                      <Button type="button" variant="outline" size="sm" onClick={() => onReviewJob(jobId)}>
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
  )
}
