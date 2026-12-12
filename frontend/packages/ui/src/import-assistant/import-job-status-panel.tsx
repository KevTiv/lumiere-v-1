"use client"

import { useTranslation } from "@lumiere/i18n"
import {
  downloadImportJobErrorsCsv,
  errorsForJob,
  canRollbackImportJob,
  type ImportJobErrorRow,
  type ImportJobRow,
} from "@lumiere/query-hooks/hooks/import-jobs"
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Undo2 } from "lucide-react"

import { Badge } from "../components/badge"
import { Button } from "../components/button"
import { FileIdentity } from "../components/file-identity"

function readCount(row: ImportJobRow, camel: keyof ImportJobRow, snake: keyof ImportJobRow): number {
  const value = row[camel] ?? row[snake]
  return typeof value === "number" ? value : Number(value ?? 0)
}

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
      <div className="flex items-center gap-2 rounded-md border border-border p-(--panel-padding) text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("common.importAssistant.jobPending")}
      </div>
    )
  }

  if (!job) {
    return (
      <div className="rounded-md border border-border p-(--panel-padding) text-sm text-muted-foreground">
        {t("common.importAssistant.jobNotFound")}
      </div>
    )
  }

  const status = String(job.status ?? "pending")
  const totalRows = readCount(job, "totalRows", "total_rows")
  const importedRows = readCount(job, "importedRows", "imported_rows")
  const errorRows = readCount(job, "errorRows", "error_rows")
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

  return (
    <section aria-label={t("common.importAssistant.jobStatusTitle")} className="@container/job-status space-y-3 rounded-md border border-border p-(--panel-padding) [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        {isSuccess ? (
          <CheckCircle2 className="h-5 w-5 text-emerald-600" />
        ) : isPartial ? (
          <AlertCircle className="h-5 w-5 text-amber-600" />
        ) : status === "failed" ? (
          <AlertCircle className="h-5 w-5 text-destructive" />
        ) : isRolledBack ? (
          <Undo2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        ) : status === "pending" ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
        ) : null}
        <p className="font-medium">{t("common.importAssistant.jobStatusTitle")}</p>
        <Badge variant={isSuccess ? "default" : isPartial ? "secondary" : status === "failed" ? "destructive" : "outline"}>
          {stateLabel}
        </Badge>
        {isRolledBack ? (
          <span className="text-xs text-muted-foreground">
            {t("common.importAssistant.rollbackComplete")}
          </span>
        ) : null}
      </div>

      {fileName ? <FileIdentity fileName={fileName} /> : null}

      <div className="grid gap-2 text-sm tabular-nums @min-[26rem]/job-status:grid-cols-3">
        <div>
          <span className="text-muted-foreground">{t("common.importAssistant.jobTotal")}: </span>
          {totalRows}
        </div>
        <div>
          <span className="text-muted-foreground">{t("common.importAssistant.jobImported")}: </span>
          {importedRows}
        </div>
        <div>
          <span className="text-muted-foreground">{t("common.importAssistant.jobErrors")}: </span>
          {errorRows}
        </div>
      </div>

      {jobErrors.length > 0 ? (
        <ul className="max-h-56 space-y-2 overflow-auto text-sm" aria-label={t("common.importAssistant.jobErrors")}>
          {jobErrors.map((row, index) => (
            <li key={String(row.id ?? index)} className="rounded border p-2 [overflow-wrap:anywhere]">
              {t("common.csvImportDialog.rowError", {
                defaultValue: "Row {{row}}: {{message}}",
                row: row.rowNumber ?? row.row_number ?? "?",
                message: row.errorMessage ?? row.error_message ?? "",
              })}
              {row.fieldName ?? row.field_name ? <span className="ml-2 text-muted-foreground">({row.fieldName ?? row.field_name})</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {onLoadMoreErrors ? (
        <Button type="button" variant="outline" size="sm" disabled={isLoadingMoreErrors} onClick={onLoadMoreErrors}>
          {isLoadingMoreErrors
            ? t("settings.importJob.errorsLoading", { defaultValue: "Loading import row errors…" })
            : t("settings.importJob.loadMoreErrors", { defaultValue: "Load more row errors" })}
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
            <Button type="button" variant="secondary" size="sm" onClick={onRetryFailedRows}>
              <RotateCcw className="mr-2 h-4 w-4" />
              {t("common.importAssistant.retryFailedRows", { count: retryRowCount })}
            </Button>
          ) : null}
        </div>
      ) : null}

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
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Undo2 className="mr-2 h-4 w-4" />
            )}
            {t("common.importAssistant.rollbackImport")}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
