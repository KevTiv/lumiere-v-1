"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Button } from "@lumiere/ui/components/button"
import { Empty, EmptyDescription, EmptyHeader } from "@lumiere/ui/components/empty"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { workbookSourceHref } from "@/lib/guided-import-workbook"
import { readWorkbookActivity, workbookEventLabels, workbookReviewHref } from "@/lib/sales-workbook-activity"

import { WorkbookDirectory } from "./workbook-directory"

export default function WorkbookActivityPage() {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const requestedCompany = useSearchParams().get("companyId")
  const inCompany = !!identity && !!organizationId && !!companyId && (!requestedCompany || requestedCompany === String(companyId))
  const { t, i18n } = useTranslation()
  const activity = useQuery({
    queryKey: ["sales-workbook-activity", identity, organizationId, companyId],
    queryFn: ({ signal }) => readWorkbookActivity(organizationId!, companyId!, signal),
    enabled: inCompany,
    refetchInterval: 15000,
    retry: false,
  })
  const title = t("workbookActivity.title", { defaultValue: "Connected Sales workbooks" })
  const documentsLabel = t("workbookActivity.documents", { defaultValue: "Documents" })
  return <div className="min-w-0 space-y-(--group-gap)">
    <DashboardHeader
      title={title}
      description="Monitor connected sales spreadsheets, sync status, and revision history."
      breadcrumbs={[{ label: documentsLabel, href: "/documents" }, { label: title }]}
      secondaryAction={inCompany && activity.data ? (
        <Button variant="outline" size="sm" render={<Link href="/settings?section=imports#guided-import" />} nativeButton={false}>
          {t("workbookActivity.openImport", { defaultValue: "Open guided import" })}
        </Button>
      ) : undefined}
    />
    {inCompany && <WorkbookDirectory key={`${identity}:${organizationId}:${companyId}`}
      context={{ identity: identity!, organizationId: organizationId!, companyId: companyId! }} />}
    {inCompany && <h2 className="text-base font-semibold">{t("workbookActivity.activity")}</h2>}
    {!inCompany ? <ModuleDataNotice state={{ status: "partial", message: t("workbookActivity.company", { defaultValue: "Select the workbook’s operating company to view its activity." }) }} />
      : activity.isError ? <ModuleDataNotice state={{ status: "error", message: t("workbookActivity.error", { defaultValue: "Workbook activity could not be read for this company." }) }} />
      : !activity.data ? <PageSkeleton kind="workspace" aria-label={t("workbookActivity.loading", { defaultValue: "Loading workbook activity…" })} />
      : <>
        {activity.data.events.length === 0 ? <Empty><EmptyHeader><EmptyDescription>{t("workbookActivity.empty", { defaultValue: "No Sales workbook activity has been recorded for this company." })}</EmptyDescription></EmptyHeader></Empty>
          : <ul className="divide-y divide-border rounded-(--panel-radius) border border-border">
            {activity.data.events.map(event => <li key={event.position} className="flex flex-wrap items-baseline justify-between gap-2 px-(--panel-padding) py-(--item-padding)">
              <div><Link href={workbookReviewHref(companyId!, event)} className="font-medium text-primary underline">{event.name}</Link>
                <p className="text-sm">{t(`workbookActivity.${event.kind}`, { defaultValue: workbookEventLabels[event.kind] })}
                  {event.revision != null && ` · ${t("workbookActivity.revision", { defaultValue: "Revision {{revision}}", revision: event.revision })}`}</p>
                {event.kind === "revision_applied" && <div className="mt-1 flex gap-3 text-sm text-primary underline">
                  {event.approvedSha256 && event.revision != null &&
                    <a href={workbookSourceHref(companyId!, event.workbookId, event.revision, event.approvedSha256)}>{t("settings.import.workbook.downloadSource", { defaultValue: "Download approved source" })}</a>}
                  {event.jobId && <Link href={`/settings/import-jobs/${event.jobId}?companyId=${companyId}`}>{t("settings.import.workbook.openReceipt", { defaultValue: "Open import receipt" })}</Link>}
                </div>}
              </div>
              <time className="text-sm text-muted-foreground" dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString(i18n.resolvedLanguage)}</time>
            </li>)}
          </ul>}
        {activity.data.hasMore && <p className="text-sm text-muted-foreground">{t("workbookActivity.latest", { defaultValue: "Showing the 50 most recent changes." })}</p>}
      </>}
  </div>
}
