"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader } from "@lumiere/ui"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { ModuleBusinessHistory } from "@lumiere/ui/entity-views/record-business-history"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useErpSession } from "@lumiere/erp-session"
import { buttonVariants } from "@lumiere/ui/components/button"
import { historyActivitySelection } from "@/lib/history-activity-navigation"
import { historyRecordHref } from "@/lib/history-record-href"
import { FORENSICS_SOURCES } from "@/lib/specialist-navigation"

export default function ActivityLogPage() {
  const { t } = useTranslation()
  const query = useSearchParams()
  const { organizationId, activeCompanyId, activeCompanyReady, identity } = useErpSession()
  const { permissionsReady, checkPermission, isAdmin } = useRBAC()
  const ready = permissionsReady && activeCompanyReady
  const canAudit = ready
    && isAdmin()
    && checkPermission("admin:audit-log", "read").allowed
    && checkPermission("business_history", "read").allowed
  const authorized = canAudit ? FORENSICS_SOURCES.filter(({ permission }) => checkPermission(permission, "read").allowed) : []
  const rawArea = query.get("area")
  const requested = rawArea === "warehouse" || rawArea === "products" ? "inventory" : rawArea
  const area = requested ? authorized.find(({ id }) => id === requested) : authorized[0]
  const selection = historyActivitySelection(query)
  return (
    <div className="min-w-0 space-y-(--group-gap)" data-testid="module-view-forensics">
      <DashboardHeader
        title={t("activityLog.title", { defaultValue: "Activity log" })}
        description={t("activityLog.description", { defaultValue: "Inspect recorded changes and open the affected business records." })}
      />
      {authorized.length > 0 && (
        <nav className="flex flex-wrap gap-2" aria-label={t("activityLog.sources", { defaultValue: "Audit sources" })}>
          {authorized.map(({ id, label }) => (
            <Link
              key={id}
              className={buttonVariants({ variant: id === area?.id ? "secondary" : "outline" })}
              href={`/forensics?area=${id}`}
              aria-current={id === area?.id ? "page" : undefined}
            >{t(label)}</Link>
          ))}
        </nav>
      )}
      {area ? (
        <div className="space-y-3">
          {selection && (
            <Link className={buttonVariants({ variant: "outline" })} href={`/forensics?area=${area.id}`}>
              {t("businessHistory.allActivity")}
            </Link>
          )}
          <ModuleBusinessHistory
            key={`${identity}:${organizationId}:${activeCompanyId}:${area.id}`}
            moduleId={area.id}
            selection={selection}
            renderEventLink={selection ? undefined : (entry, companyId) => (
              <Link
                className={buttonVariants({ variant: "outline", size: "sm" })}
                href={`/forensics?${new URLSearchParams({ area: area.id, historyEvent: entry.id, historyCompany: companyId })}`}
              >
                {t("businessHistory.openChange")}
              </Link>
            )}
            renderRecordLink={(entry) => {
              const href = historyRecordHref(entry.resource, entry.recordId)
              return href ? (
                <Link className={buttonVariants({ variant: "ghost", size: "sm" })} href={href}>
                  {t("businessHistory.openRecord")}
                </Link>
              ) : null
            }}
          />
        </div>
      ) : !ready ? (
        <PageSkeleton kind="workspace" aria-label={t("common.loading", { defaultValue: "Loading…" })} />
      ) : (
        <ModuleDataNotice
          state={{
            status: "denied",
            message: t("common.recordsDenied", { defaultValue: "You do not have access to these records." }),
          }}
        />
      )}
    </div>
  )
}
