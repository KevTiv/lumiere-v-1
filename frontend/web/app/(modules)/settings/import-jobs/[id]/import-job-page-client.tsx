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
import { rollbackReviewedImport } from "../../../../../lib/reviewed-import-rollback"
import {
  useExactImportJobErrors,
  useExactImportJob,
  useRollbackImportJob,
  canRollbackImportJob,
} from "@lumiere/query-hooks/hooks/import-jobs"

import { hasValidOrganizationId } from "@/lib/org-scoped"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@lumiere/ui/components/empty"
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

  if (!activeCompanyReady) {
    return (
      <PageSkeleton
        kind="record"
        aria-label={t("common.loading", { defaultValue: "Loading…" })}
      />
    )
  }
  if (!Number.isSafeInteger(operatingCompanyId) || operatingCompanyId <= 0) {
    return (
      <div
        role="status"
        className="rounded-(--panel-radius) border border-dashed p-(--panel-padding) text-sm text-muted-foreground"
      >
        {t("settings.importTask.companyRequired", { defaultValue: "Select an operating company to start or review an import." })}
      </div>
    )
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
          <span className="block">{(job.tableName ?? job.table_name) === "product"
            ? t("settings.importJob.rollbackProducts", { defaultValue: "This deactivates the products created by this job. Other products stay unchanged." })
            : t("settings.importJob.rollbackEffect", { defaultValue: "This removes records created by this import when the server confirms they are still eligible. Changed or dependent records can prevent rollback. Review the import and its row errors before continuing." })}</span>
        </span>,
        confirmLabel: t("settings.import.confirmRollback", { defaultValue: "Confirm rollback" }),
      })
      if (!accepted || activeScope.current !== scope) return
      await rollbackReviewedImport(job, jobs.refetch, rollbackJob.mutateAsync, () => activeScope.current === scope)
    } catch (e) {
      if (activeScope.current === scope) setRollbackError(e instanceof Error ? e.message : t("common.importAssistant.rollbackFailed"))
    } finally {
      reviewing.current = false
    }
  }

  const backButton = (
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
  )

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title={title}
        description={`#${jobId}`}
        breadcrumbs={[
          { label: "Settings", href: "/settings" },
          { label: "Imports", href: "/settings?section=import" },
          { label: `#${jobId}` },
        ]}
        secondaryAction={backButton}
      />
      {rollbackError ? (
        <p role="alert" className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
          {rollbackError}
        </p>
      ) : null}
      <ModuleDataNotice state={jobsState} />
      {jobsState.status === "ready" ? (
        job ? (
          <>
            <ModuleDataNotice state={errorsState} />
            {errorsState.status === "loading" ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("settings.importJob.errorsLoading", { defaultValue: "Loading import row errors…" })}
              </p>
            ) : null}
            <ImportJobStatusPanel
              job={job}
              onRollback={errorsState.status === "ready" && !errors.hasNextPage ? () => void handleRollback() : undefined}
              isRollbackPending={rollbackJob.isPending}
              errors={errorsState.status === "ready" ? errorRows : []}
              onLoadMoreErrors={errorsState.status === "ready" && errors.hasNextPage ? () => void errors.fetchNextPage() : undefined}
              isLoadingMoreErrors={errors.isFetchingNextPage}
              isLoading={false}
              fileName={String(job.fileName ?? job.file_name ?? "") || undefined}
            />
            <SubmittedImportLinks job={job} organizationId={organizationId} companyId={companyId} />
          </>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("common.importAssistant.jobNotFound")}</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>{backButton}</EmptyContent>
          </Empty>
        )
      ) : jobsState.status === "loading" ? (
        <PageSkeleton kind="record" aria-label={t("common.importAssistant.jobPending")} />
      ) : null}
      {dialog}
    </div>
  )
}
