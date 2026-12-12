"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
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
  return <section className="mx-auto w-full max-w-5xl space-y-(--section-gap) p-(--panel-padding) sm:p-(--group-gap)">
    <Link href="/documents" className="text-sm text-primary underline">{t("workbookActivity.documents", { defaultValue: "Documents" })}</Link>
    <h1 className="text-2xl font-semibold">{title}</h1>
    {inCompany && <WorkbookDirectory key={`${identity}:${organizationId}:${companyId}`}
      context={{ identity: identity!, organizationId: organizationId!, companyId: companyId! }} />}
    {inCompany && <h2 className="text-lg font-semibold">{t("workbookActivity.activity")}</h2>}
    {!inCompany ? <p role="alert">{t("workbookActivity.company", { defaultValue: "Select the workbook’s operating company to view its activity." })}</p>
      : activity.isError ? <p role="alert">{t("workbookActivity.error", { defaultValue: "Workbook activity could not be read for this company." })}</p>
      : !activity.data ? <p role="status">{t("workbookActivity.loading", { defaultValue: "Loading workbook activity…" })}</p>
      : <>
        <Link className="text-primary underline" href="/settings?section=imports#guided-import">{t("workbookActivity.openImport", { defaultValue: "Open guided import" })}</Link>
        {activity.data.events.length === 0 ? <p>{t("workbookActivity.empty", { defaultValue: "No Sales workbook activity has been recorded for this company." })}</p>
          : <ul className="divide-y divide-border rounded-lg border border-border">
            {activity.data.events.map(event => <li key={event.position} className="flex flex-wrap items-baseline justify-between gap-2 p-3">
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
  </section>
}
