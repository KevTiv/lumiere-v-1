"use client"

import type { MouseEvent, ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { apiFetch } from "./api-fetch"
import { holdLabel, reviewLabels } from "./changeset-review/labels"
import { readImportReviewBrief, type ImportReviewBriefScope } from "./import-review-brief"

export function ImportReviewBriefCard({
  scope, taskId, onNavigate,
}: {
  scope: ImportReviewBriefScope
  taskId: string
  onNavigate?: (href: string) => void
}) {
  const { t, i18n } = useTranslation()
  const label = reviewLabels(i18n?.language)
  const query = useQuery({
    queryKey: ["import-review-brief", scope.identity, scope.organizationId, scope.companyId, taskId],
    queryFn: ({ signal }) => readImportReviewBrief(apiFetch, scope, taskId, signal),
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })

  const link = (href: string, text: ReactNode) => (
    <a
      className="font-medium underline underline-offset-4"
      href={href}
      onClick={onNavigate && ((event: MouseEvent<HTMLAnchorElement>) => {
        if (event.defaultPrevented || event.button !== 0 ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault()
        onNavigate(href)
      })}
    >
      {text}
    </a>
  )

  const brief = query.data
  let content: ReactNode
  if (query.isFetching) {
    content = <p role="status">{t("settings.importReview.brief.loading", { defaultValue: "Checking saved review decisions…" })}</p>
  } else if (query.isError || query.isPaused || !brief || brief.kind === "unavailable") {
    content = <p role="alert">{t("settings.importReview.brief.unavailable", { defaultValue: "The saved import review is unavailable." })}</p>
  } else if (brief.kind === "denied") {
    content = <p role="status">{label("denied")}</p>
  } else if (brief.kind === "not_prepared") {
    content = (
      <p role="status">
        {brief.status === "failed"
          ? t("settings.importReview.brief.preparationFailed", { defaultValue: "Preparation failed. Check the saved sources for details." })
          : t("settings.importReview.brief.notPrepared", { defaultValue: "There are no prepared import decisions for this task yet." })}{" "}
        {link(brief.href, t("settings.importTask.nextSources", { defaultValue: "Open Sources" }))}
      </p>
    )
  } else {
    const { pending, comparison, sourceRows } = brief
    content = (
      <>
        <p>
          {t("settings.importReview.brief.prepared", {
            defaultValue: "{{total}} saved source rows · {{pending}} still need source review",
            total: sourceRows,
            pending: pending.rowCount,
          })}
        </p>
        {brief.coverageComplete === false && (
          <p>{t("settings.importReview.brief.incomplete", { defaultValue: "This review covers only the prepared portion of the source files." })}</p>
        )}
        {comparison === "unavailable" ? (
          <p role="status">{label("unavailable")}</p>
        ) : comparison.groupCount > 0 ? (
          <div className="space-y-1">
            <p className="font-medium">
              {t("settings.importReview.brief.comparisonRows", {
                defaultValue: "Comparison questions · {{count}} distinct source rows",
                count: comparison.rowCount,
              })}
            </p>
            <ul className="space-y-2">
              {comparison.groups.map(({ id, record, rowCount, reason, holds, blocker, adapter, href }) => (
                <li key={id} className="border-s-2 ps-2">
                  <p>{label(adapter)} · {record}</p>
                  <p>
                    {label(reason)}{" · "}
                    {t("settings.importReview.brief.affectedRows", { defaultValue: "Affected rows: {{count}}", count: rowCount })}
                  </p>
                  {(blocker || holds.length > 0) && (
                    <p className="text-muted-foreground">
                      {[...new Set(blocker ? [blocker, ...holds] : holds)].map((code) => holdLabel(code, label)).join(" · ")}
                    </p>
                  )}
                  {link(href, label("reviewGroup"))}
                </li>
              ))}
            </ul>
            {comparison.groupCount > comparison.groups.length && (
              <p>{t("settings.importReview.brief.moreComparisonGroups", {
                defaultValue: "Showing {{shown}} of {{total}} comparison groups.",
                shown: comparison.groups.length,
                total: comparison.groupCount,
              })}</p>
            )}
          </div>
        ) : pending.groupCount === 0 ? (
          <p role="status">
            {t("settings.importReview.brief.noDecisions", {
              defaultValue: "No pending source decisions or comparison conflicts in the prepared rows. This does not verify any ERP changes.",
            })}
          </p>
        ) : null}
        {pending.groupCount > 0 && (
          <div className="space-y-1">
            <p className="font-medium">{t("settings.importReview.brief.sourceQueues", { defaultValue: "Pending source reviews" })}</p>
            <ul className="space-y-2">
              {pending.groups.map(({ id, title, rowCount, href }) => (
                <li key={id} className="border-s-2 ps-2">
                  <p>{title}</p>
                  <p>{t("settings.importReview.brief.sourceReviewRequired", {
                    defaultValue: "Unresolved source rows: {{count}}",
                    count: rowCount,
                  })}</p>
                  {link(href, t("settings.importReview.brief.openSourceReview", { defaultValue: "Review source rows" }))}
                </li>
              ))}
            </ul>
            {pending.groupCount > pending.groups.length && (
              <p>{t("settings.importReview.brief.moreSourceGroups", {
                defaultValue: "Showing {{shown}} of {{total}} source reviews.",
                shown: pending.groups.length,
                total: pending.groupCount,
              })}</p>
            )}
          </div>
        )}
        {comparison !== "unavailable" && comparison.groupCount > 0 && comparison.groupCount + pending.groupCount > 1 && (
          <p className="text-muted-foreground">{t("settings.importReview.brief.overlap", {
            defaultValue: "The same source row can appear in more than one group. Do not add these counts together.",
          })}</p>
        )}
        <p>{link(brief.href, t("settings.importTask.nextDecisions", { defaultValue: "Open Decisions" }))}</p>
      </>
    )
  }
  return (
    <section className="min-w-0 space-y-3 break-words rounded-(--panel-radius) border p-(--panel-padding) text-sm" data-testid="import-review-brief">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t("settings.importReview.brief.title", { defaultValue: "Import review brief" })}</h3>
        <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t("common.refresh", { defaultValue: "Refresh" })}
        </Button>
      </div>
      {content}
    </section>
  )
}
