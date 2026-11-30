"use client"

import Link from "next/link"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { Button, buttonVariants } from "@lumiere/ui/components/button"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { MissingOrganization } from "@lumiere/ui"
import { DailyWorkWorkspace } from "../../../components/daily-work-workspace"
import { personIdentity } from "../../../lib/authorized-people"
import { useSavedImportTaskList } from "../../../lib/saved-import-task-picker"
import type { SavedImportScope } from "../../../lib/use-saved-import-task"
import { assignedImportReviews } from "./assigned-import-reviews"

export function MyWorkClient({ organizationId }: { organizationId?: number }) {
  if (organizationId == null || organizationId <= 0)
    return <MissingOrganization />
  return (
    <div className="min-w-0 space-y-4">
      <DailyWorkWorkspace organizationId={organizationId} />
      <AssignedImportReviews organizationId={organizationId} />
    </div>
  )
}

function AssignedImportReviews({ organizationId }: { organizationId: number }) {
  const session = useErpSession()
  const { currentUser, isAdmin, permissionsReady, policies, roles } = useRBAC()
  const identity = personIdentity(session.identity)
  const companyId = session.activeCompanyId
  if (permissionsReady !== true || !isAdmin() || !identity || personIdentity(currentUser?.id) !== identity
    || session.organizationId !== organizationId || session.activeCompanyReady !== true
    || companyId == null || !Number.isSafeInteger(companyId) || companyId <= 0
    || !session.companyIds?.includes(companyId)) return null

  const scope = { identity, organizationId, companyId }
  return (
    <AssignedImportReviewList
      key={JSON.stringify([scope, currentUser, policies, roles])}
      scope={scope}
    />
  )
}

function AssignedImportReviewList({ scope }: { scope: SavedImportScope }) {
  const { t } = useTranslation()
  const query = useSavedImportTaskList(scope)
  const ready = query.isFetchedAfterMount && query.isSuccess && query.fetchStatus !== "paused"
    && (!query.isFetching || query.isFetchingNextPage)
  const reviews = ready && query.isSuccess
    ? assignedImportReviews(query.data.pages.flatMap(page => page.tasks), scope)
    : []
  const canLoadMore = ready && query.hasNextPage
  if (!reviews.length && !canLoadMore && !query.isError) return null

  return (
    <section className="min-w-0 space-y-3 rounded-lg border p-4" aria-labelledby="assigned-import-review-heading">
      <h2 className="font-semibold" id="assigned-import-review-heading">{t("settings.importHandoff.title")}</h2>
      {query.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm">{query.error.message}</p>
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            {t("common.refresh")}
          </Button>
        </div>
      ) : null}
      {reviews.length > 0 && (
        <ul className="divide-y">
          {reviews.map(review => (
            <li key={review.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <h3 className="break-words text-sm font-medium">{review.title || review.fileName}</h3>
                <p className="text-sm text-muted-foreground">
                  {t("settings.importTask.taskPending", { files: review.fileCount, pending: review.pending })}
                </p>
              </div>
              <Link href={review.href} prefetch={false} className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("settings.importTask.openSourceReview")}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {canLoadMore ? (
        <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
          {t("settings.importTask.loadMore")}
        </Button>
      ) : null}
    </section>
  )
}
