"use client"

import { useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import { useAuditLog } from "@lumiere/query-hooks/hooks/auth"
import { ChevronRight } from "lucide-react"
import { ActivityTimeline, ActivityTimelineItem, dayHeading } from "../components/activity-timeline"
import { Skeleton } from "../components/skeleton"
import { cn } from "../lib/utils"
import { useIdentityLabelMap } from "../hooks/use-identity-label-map"
import { auditEvent, auditFieldNames } from "../lib/audit-log-model"
import { resolveIdentityLabel } from "../lib/identity-label"
import { AuditEventChanges, auditFieldLabel } from "./audit-event-changes"

interface RecordAuditTabProps {
  tableName: string
  recordId: string | number | bigint
  className?: string
}

export function LegacyRecordAuditTab({ tableName, recordId, className }: RecordAuditTabProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n?.resolvedLanguage ?? i18n?.language
  const { organizationId } = useErpSession()
  const orgReady = hasValidOrganizationId(organizationId)
  const orgBigInt = orgReady ? BigInt(organizationId) : 0n
  const auditQuery = useAuditLog(orgBigInt)
  const identityLabelMap = useIdentityLabelMap(orgBigInt)

  const recordIdStr = String(recordId)
  const tableNorm = tableName.trim().toLowerCase()

  const entries = useMemo(
    () => (auditQuery.data ?? []).map(auditEvent)
      .filter((event) => event.tableName.toLowerCase() === tableNorm && event.recordId === recordIdStr)
      .sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0)),
    [auditQuery.data, recordIdStr, tableNorm],
  )

  if (!orgReady) {
    return (
      <p className="text-sm text-muted-foreground">
        Sign in to view audit history.
      </p>
    )
  }

  if (auditQuery.isLoading) {
    return (
      <div className={cn("space-y-3", className)} data-testid="record-audit-loading">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-14 w-full rounded-lg" />
        ))}
      </div>
    )
  }

  if (auditQuery.isError) {
    return <p role="alert">{t("recordChanges.error")}</p>
  }

  if (entries.length === 0) {
    return (
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>{t("businessHistory.legacyCoverage")}</p>
        <p data-testid="record-audit-empty">{t("businessHistory.legacyEmpty")}</p>
      </div>
    )
  }

  return (
    <div className={cn("space-y-3", className)}>
      <p className="text-sm text-muted-foreground">{t("businessHistory.legacyCoverage")}</p>
      <ActivityTimeline data-testid="record-audit-list">
        {entries.map((entry, index) => (
          <ActivityTimelineItem
            key={entry.id}
            kind={entry.kind}
            day={dayHeading(entry.occurredAt, entries[index - 1]?.occurredAt, locale)}
            data-testid={`record-audit-entry-${entry.id}`}
          >
            <details className="group/event min-w-0 rounded-(--panel-radius) border border-transparent open:border-border open:bg-card">
              <summary className="flex min-w-0 cursor-pointer list-none items-start gap-2 rounded-(--panel-radius) px-2 py-1 text-sm hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
                  <ChevronRight className="size-4 text-muted-foreground transition-transform group-open/event:rotate-90 motion-reduce:transition-none rtl:-scale-x-100 rtl:group-open/event:rotate-90" />
                </span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block font-medium [overflow-wrap:anywhere]">
                    {[entry.action || "EVENT", auditFieldNames(entry).map(auditFieldLabel).join(", ")].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    <time className="tabular-nums" dateTime={entry.occurredAt?.toISOString()}>
                      {entry.occurredAt?.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) ?? t("settings.auditLog.timeNotRecorded")}
                    </time>
                    {" · "}
                    {entry.actor
                      ? identityLabelMap.get(entry.actor) ?? resolveIdentityLabel(`0x${entry.actor}`, identityLabelMap)
                      : t("settings.auditLog.actorNotRecorded")}
                  </span>
                </span>
              </summary>
              <div className="min-w-0 border-t border-border p-(--panel-padding)"><AuditEventChanges event={entry} /></div>
            </details>
          </ActivityTimelineItem>
        ))}
      </ActivityTimeline>
    </div>
  )
}
