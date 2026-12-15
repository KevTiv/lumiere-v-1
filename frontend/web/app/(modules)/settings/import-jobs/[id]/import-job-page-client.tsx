"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"

import { useTranslation } from "@lumiere/i18n"
import {
  ImportJobStatusPanel,
  MissingOrganization,
} from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import { useErpSession } from "@lumiere/erp-session"
import { importTaskHref } from "../../../../../lib/import-task-navigation"
import { SubmittedImportLinks } from "../../../../../lib/submitted-import-links"
import {
  useExactImportJobErrors,
  useExactImportJob,
  useRollbackImportJob,
  canRollbackImportJob,
} from "@lumiere/query-hooks/hooks/import-jobs"

import { hasValidOrganizationId } from "@/lib/org-scoped"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"

interface ImportJobPageClientProps {
  jobId: string
  organizationId?: number
  fromTask?: string
  fromCompanyId?: string
}

export function ImportJobPageClient({ jobId, organizationId, fromTask, fromCompanyId }: ImportJobPageClientProps) {
  const { t } = useTranslation()
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const operatingCompanyId = Number(activeCompanyId)

  if (!hasValidOrganizationId(organizationId)) {
    return <MissingOrganization />
  }

  if (!activeCompanyReady) return <p role="status" className="p-4 text-sm text-muted-foreground sm:p-6">{t("common.loading", { defaultValue: "Loading…" })}</p>
  if (!Number.isSafeInteger(operatingCompanyId) || operatingCompanyId <= 0) {
    return <p className="p-4 text-sm text-muted-foreground sm:p-6">{t("settings.importTask.companyRequired", { defaultValue: "Select an operating company to start or review an import." })}</p>
  }

  const savedTaskHref = activeCompanyReady && Number.isSafeInteger(operatingCompanyId) && operatingCompanyId > 0 &&
    fromCompanyId === String(operatingCompanyId) && fromTask && /^[a-f0-9]{32}$/.test(fromTask)
    ? importTaskHref({ taskId: fromTask, companyId: operatingCompanyId, view: "results" })
    : undefined
  return (
    <ImportJobPageLoaded
      key={`${organizationId}:${operatingCompanyId}:${jobId}`}
      companyId={operatingCompanyId}
      jobId={jobId}
      organizationId={BigInt(organizationId)}
      savedTaskHref={savedTaskHref}
      title={t("common.importAssistant.jobStatusTitle", { defaultValue: "Import job status" })}
    />
  )
}

function ImportJobPageLoaded({
  jobId,
  organizationId,
  companyId,
  title,
  savedTaskHref,
}: {
  jobId: string
  organizationId: bigint
  companyId: number
  title: string
  savedTaskHref?: string
}) {
  const jobs = useExactImportJob(organizationId, companyId, jobId)
  const rollbackJob = useRollbackImportJob(organizationId)
  const [rollbackError, setRollbackError] = useState<string | null>(null)
  const { t } = useTranslation()
  const { confirm, dismiss, dialog } = useConfirmDialog()
  const reviewing = useRef(false)
  const scope = `${organizationId}:${companyId}:${jobId}`
  const activeScope = useRef<string | null>(scope)
  activeScope.current = scope
  useEffect(() => {
    activeScope.current = scope
    dismiss()
    setRollbackError(null)
    return () => { activeScope.current = null }
  }, [scope, dismiss])
  const jobsState = moduleQueryState(jobs)
  const job = jobsState.status === "ready" ? jobs.data?.find((row) => String(row.id ?? "") === jobId) : undefined
  const errors = useExactImportJobErrors(organizationId, companyId, jobId, !!job)
  const errorRows = errors.data?.pages.flatMap((page) => page.data) ?? []
  const errorsState = moduleQueryState({ ...errors, data: errorRows })

  const handleRollback = async () => {
    if (!job?.id || reviewing.current || rollbackJob.isPending || jobsState.status !== "ready" || errorsState.status !== "ready" || errors.hasNextPage || !canRollbackImportJob(job)) return
    reviewing.current = true
    setRollbackError(null)
    try {
      const exactJobId = parseStrictU64(job.id)
      if (!exactJobId || exactJobId <= 0n) throw new Error(t("settings.importJob.invalidJobId", { defaultValue: "The import job identifier could not be verified. No rollback was submitted." }))
      const accepted = await confirm({
        title: t("common.importAssistant.rollbackImport"),
        description: <span className="space-y-2">
          <span className="block">{t("settings.importJob.rollbackScope", {
            defaultValue: "Roll back import #{{id}}: {{file}} ({{table}}).",
            id: String(job.id), file: job.fileName ?? job.file_name ?? "—", table: job.tableName ?? job.table_name ?? "—",
          })}</span>
          <span className="block">{t("settings.importJob.rollbackEffect", { defaultValue: "This removes records created by this import when the server confirms they are still eligible. Changed or dependent records can prevent rollback. Review the import and its row errors before continuing." })}</span>
        </span>,
        confirmLabel: t("settings.import.confirmRollback", { defaultValue: "Confirm rollback" }),
      })
      if (!accepted || activeScope.current !== scope) return
      // The confirmation is a review checkpoint, not authority to reuse stale job state.
      const refreshed = await jobs.refetch()
      if (refreshed.isError || activeScope.current !== scope) throw new Error(t("settings.importJob.rollbackReadFailed", { defaultValue: "The import could not be refreshed. No rollback was submitted. Retry the job source." }))
      const currentJob = refreshed.data?.find((row) => String(row.id ?? "") === String(exactJobId))
      if (!canRollbackImportJob(currentJob) || currentJob?.status !== job.status || currentJob?.metadata !== job.metadata
        || (currentJob?.importedRows ?? currentJob?.imported_rows) !== (job.importedRows ?? job.imported_rows)
        || (currentJob?.tableName ?? currentJob?.table_name) !== (job.tableName ?? job.table_name)
        || (currentJob?.fileName ?? currentJob?.file_name) !== (job.fileName ?? job.file_name)) {
        throw new Error(t("settings.importJob.rollbackChanged", { defaultValue: "The import changed or is no longer eligible. Review its current status before requesting rollback again." }))
      }
      await rollbackJob.mutateAsync(exactJobId)
    } catch (e) {
      if (activeScope.current === scope) setRollbackError(e instanceof Error ? e.message : t("common.importAssistant.rollbackFailed"))
    } finally {
      reviewing.current = false
    }
  }

  return (
    <main className="mx-auto w-full min-w-0 max-w-4xl space-y-(--group-gap) p-(--panel-padding) sm:p-(--group-gap)">
      <header className={workspaceStyles.pageHeader}>
        <div className="min-w-0" data-ui="page-header-copy">
          <h1 className="ui-page-title">{title}</h1>
          <p className="text-sm text-muted-foreground">#{jobId}</p>
        </div>
        <div className={workspaceStyles.actions} data-ui="page-header-actions">
          <Button
            variant="outline"
            size="sm"
            render={<Link href={savedTaskHref ?? "/settings?section=imports"} />}
            nativeButton={false}
          >
            {savedTaskHref
              ? t("settings.importJob.backToResults", { defaultValue: "Back to ERP results" })
              : t("settings.importJob.backToImports", { defaultValue: "Back to Data import" })}
          </Button>
        </div>
      </header>
      {rollbackError ? (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
          {rollbackError}
        </p>
      ) : null}
      <ModuleDataNotice state={jobsState} />
      {jobsState.status === "ready" ? <>
      <ModuleDataNotice state={errorsState} />
      {errorsState.status === "loading" ? <p role="status" className="text-sm text-muted-foreground">{t("settings.importJob.errorsLoading", { defaultValue: "Loading import row errors…" })}</p> : null}
      <ImportJobStatusPanel
        job={job}
        onRollback={errorsState.status === "ready" && !errors.hasNextPage ? () => void handleRollback() : undefined}
        isRollbackPending={rollbackJob.isPending}
        errors={errorsState.status === "ready" ? errorRows : []}
        onLoadMoreErrors={errorsState.status === "ready" && errors.hasNextPage ? () => void errors.fetchNextPage() : undefined}
        isLoadingMoreErrors={errors.isFetchingNextPage}
        isLoading={false}
        fileName={String(job?.fileName ?? job?.file_name ?? "") || undefined}
      />
      {job ? <SubmittedImportLinks job={job} organizationId={organizationId} companyId={companyId} /> : null}
      </> : jobsState.status === "loading" ? <p role="status">{t("common.importAssistant.jobPending")}</p> : null}
      {dialog}
    </main>
  )
}
