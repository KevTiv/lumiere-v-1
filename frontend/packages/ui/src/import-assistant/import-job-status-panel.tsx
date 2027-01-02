"use client"

import { useTranslation } from "@lumiere/i18n"
import {
  downloadImportJobErrorsCsv,
  errorsForJob,
  canRollbackImportJob,
  importJobCounts,
  type ImportJobErrorRow,
  type ImportJobRow,
} from "@lumiere/query-hooks/hooks/import-jobs"
import { AlertCircle, CheckCircle2, FileSpreadsheet, RotateCcw } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"

import { Button } from "../components/button"
import { FileIdentity } from "../components/file-identity"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessStatus,
} from "../components/process-tree"

export type ImportJobStatusPanelProps = {
  job?: ImportJobRow
  errors: ImportJobErrorRow[]
  isLoading?: boolean
  fileName?: string
  onRetryFailedRows?: () => void
  retryRowCount?: number
  onRollback?: () => void
  isRollbackPending?: boolean
  onLoadMoreErrors?: () => void
  isLoadingMoreErrors?: boolean
}

export function ImportJobStatusPanel({
  job,
  errors,
  isLoading = false,
  fileName,
  onRetryFailedRows,
  retryRowCount = 0,
  onRollback,
  isRollbackPending = false,
  onLoadMoreErrors,
  isLoadingMoreErrors = false,
}: ImportJobStatusPanelProps) {
  const { t } = useTranslation()

  if (isLoading && !job) {
    return (
      <ProcessCard>
        <ProcessGroup
          monogram="IM"
          tone="info"
          title={t("common.importAssistant.jobStatusTitle")}
          summary={t("common.importAssistant.jobPending")}
          status="running"
        />
      </ProcessCard>
    )
  }

  if (!job) {
    return (
      <div className="rounded-(--panel-radius) border border-border p-(--panel-padding) text-sm text-muted-foreground">
        {t("common.importAssistant.jobNotFound")}
      </div>
    )
  }

  const status = String(job.status ?? "pending")
  const { totalRows, importedRows, errorRows } = importJobCounts(job)
  const jobErrors = errorsForJob(errors, job)
  const isSuccess = status === "success"
  const isPartial = status === "partial"
  const isRolledBack = status === "rolled_back"
  const stateLabels = {
    pending: t("settings.importTask.nativeJobStatus.pending", { defaultValue: "Pending" }),
    success: t("settings.importTask.nativeJobStatus.success", { defaultValue: "Success" }),
    partial: t("settings.importTask.nativeJobStatus.partial", { defaultValue: "Partial" }),
    failed: t("settings.importTask.nativeJobStatus.failed", { defaultValue: "Failed" }),
    rolled_back: t("settings.importTask.nativeJobStatus.rolled_back", { defaultValue: "Rolled back" }),
  }
  const stateLabel = Object.hasOwn(stateLabels, status)
    ? stateLabels[status as keyof typeof stateLabels]
    : t("settings.importJob.unknownStatus", { defaultValue: "Status unavailable" })
  const showRollback = canRollbackImportJob(job) && onRollback

  const jobProcessStatus: ProcessStatus = isSuccess
    ? "done"
    : isPartial
      ? "attention"
      : status === "failed"
        ? "failed"
        : status === "pending"
          ? "running"
          : isRolledBack
            ? "idle"
            : "unavailable"

  return (
    <section
      aria-label={t("common.importAssistant.jobStatusTitle")}
      className="@container/job-status min-w-0 [overflow-wrap:anywhere]"
    >
      <ProcessCard>
        <ProcessGroup
          monogram="IM"
          tone={
            isSuccess
              ? "success"
              : isPartial
                ? "warning"
                : status === "failed"
                  ? "destructive"
                  : "category-1"
          }
          title={t("common.importAssistant.jobStatusTitle")}
          summary={
            isRolledBack
              ? t("common.importAssistant.rollbackComplete")
              : `${importedRows} / ${totalRows}`
          }
          status={jobProcessStatus}
          statusLabel={stateLabel}
          defaultOpen
          bodyClassName="space-y-3"
        >
          {fileName ? <FileIdentity fileName={fileName} /> : null}

          <ProcessBranch
            title={fileName || "Import summary"}
            summary={`${t("common.importAssistant.jobTotal")}: ${totalRows} · ${t("common.importAssistant.jobImported")}: ${importedRows} · ${t("common.importAssistant.jobErrors")}: ${errorRows}`}
          >
            <ProcessStep
              icon={<FileSpreadsheet />}
              iconTone="category-1"
              title={
                <>
                  <span className="font-normal text-muted-foreground">
                    {t("common.importAssistant.jobTotal")}:
                  </span>{" "}
                  <span className="tabular-nums">{totalRows}</span>
                </>
              }
              status="done"
            />
            <ProcessStep
              icon={<CheckCircle2 />}
              iconTone={importedRows > 0 ? "success" : "neutral"}
              title={
                <>
                  <span className="font-normal text-muted-foreground">
                    {t("common.importAssistant.jobImported")}:
                  </span>{" "}
                  <span className="tabular-nums">{importedRows}</span>
                </>
              }
              status={
                status === "pending"
                  ? "running"
                  : importedRows > 0
                    ? "done"
                    : "idle"
              }
            />
            <ProcessStep
              icon={errorRows > 0 ? <AlertCircle /> : <CheckCircle2 />}
              iconTone={errorRows > 0 ? "destructive" : "success"}
              title={
                <>
                  <span className="font-normal text-muted-foreground">
                    {t("common.importAssistant.jobErrors")}:
                  </span>{" "}
                  <span className="tabular-nums">{errorRows}</span>
                </>
              }
              status={errorRows > 0 ? "failed" : "done"}
              collapsible={false}
            >
              {jobErrors.length > 0 || onLoadMoreErrors ? (
                <div className="space-y-2.5">
                  {jobErrors.length > 0 ? (
                    <ul
                      className="max-h-56 space-y-1.5 overflow-auto text-xs"
                      aria-label={t("common.importAssistant.jobErrors")}
                    >
                      {jobErrors.map((row, index) => (
                        <li key={String(row.id ?? index)} className="[overflow-wrap:anywhere]">
                          {t("common.csvImportDialog.rowError", {
                            defaultValue: "Row {{row}}: {{message}}",
                            row: row.rowNumber ?? row.row_number ?? "?",
                            message: row.errorMessage ?? row.error_message ?? "",
                          })}
                          {row.fieldName ?? row.field_name ? (
                            <span className="ml-2 text-muted-foreground">
                              ({row.fieldName ?? row.field_name})
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {onLoadMoreErrors ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isLoadingMoreErrors}
                      onClick={onLoadMoreErrors}
                    >
                      {isLoadingMoreErrors
                        ? t("settings.importJob.errorsLoading", {
                            defaultValue: "Loading import row errors…",
                          })
                        : t("settings.importJob.loadMoreErrors", {
                            defaultValue: "Load more row errors",
                          })}
                    </Button>
                  ) : null}

                  {jobErrors.length > 0 && !onLoadMoreErrors ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          downloadImportJobErrorsCsv(
                            jobErrors,
                            `${fileName?.replace(/\.csv$/i, "") || "import"}-errors.csv`,
                          )
                        }
                      >
                        {t("common.importAssistant.downloadErrors")}
                      </Button>
                      {onRetryFailedRows && retryRowCount > 0 ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={onRetryFailedRows}
                        >
                          <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
                          {t("common.importAssistant.retryFailedRows", {
                            count: retryRowCount,
                          })}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </ProcessStep>
          </ProcessBranch>

          {showRollback ? (
            <div>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={isRollbackPending}
                onClick={onRollback}
              >
                {isRollbackPending ? (
                  <Spinner aria-hidden="true" className="mr-2" />
                ) : (
                  <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
                )}
                {t("common.importAssistant.rollbackImport")}
              </Button>
            </div>
          ) : null}
        </ProcessGroup>
      </ProcessCard>
    </section>
  )
}
