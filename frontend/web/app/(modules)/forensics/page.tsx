"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader } from "@lumiere/ui"
import { ModuleBusinessHistory } from "@lumiere/ui/entity-views/record-business-history"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useErpSession } from "@lumiere/erp-session"
import { buttonVariants } from "@lumiere/ui/components/button"
import { historyActivitySelection } from "@/lib/history-activity-navigation"
import { historyRecordHref } from "@/lib/history-record-href"

const sources = [
  { id: "accounting", label: "nav.accounting", permission: "module:accounting" },
  { id: "sales", label: "nav.sales", permission: "module:sales" },
  { id: "purchasing", label: "nav.purchasing", permission: "module:purchasing" },
  { id: "warehouse", label: "modules.tabGroups.warehouse", permission: "module:inventory" },
] as const

export default function ForensicsPage() {
  const { t } = useTranslation()
  const query = useSearchParams()
  const { organizationId, activeCompanyId, activeCompanyReady, identity } = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const ready = permissionsReady && activeCompanyReady
  const canAudit = ready
    && checkPermission("dashboard:analytics", "read").allowed
    && checkPermission("admin:audit-log", "read").allowed
    && checkPermission("business_history", "read").allowed
  const authorized = canAudit ? sources.filter(({ permission }) => checkPermission(permission, "read").allowed) : []
  const requested = query.get("area")
  const area = requested ? authorized.find(({ id }) => id === requested) : authorized[0]
  const selection = historyActivitySelection(query)
  return (
    <div className="min-w-0 space-y-4" data-testid="module-view-forensics">
      <DashboardHeader
        title={t("forensics.page.title")}
        description={t("forensics.page.activityDescription", { defaultValue: "Inspect recorded changes and open the affected business records." })}
      />
      {authorized.length > 0 && (
        <nav className="flex flex-wrap gap-2" aria-label={t("forensics.page.sources", { defaultValue: "Audit sources" })}>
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
      ) : <p role="status" className="text-sm text-muted-foreground">
        {ready
          ? t("common.recordsDenied", { defaultValue: "You do not have access to these records." })
          : t("common.loading", { defaultValue: "Loading…" })}
      </p>}
    </div>
  )
}
