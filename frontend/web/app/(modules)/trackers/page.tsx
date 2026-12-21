"use client"

import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader } from "@lumiere/ui"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { ModulePageComposition, usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"

export default function TrackersPage() {
  const { t } = useTranslation()
  const { target, slot } = usePageCompositionActionSlot()
  const { permissionsReady, checkPermission } = useRBAC()
  const title = t("trackers.page.title")
  const canRead = permissionsReady && checkPermission("dashboard:analytics", "read").allowed
  const canReadWidgets = canRead && checkPermission("dashboard_widget", "read").allowed
  return (
    <div className="min-w-0 space-y-4" data-testid="module-view-trackers">
      <DashboardHeader title={title} secondaryAction={canReadWidgets ? slot : undefined} />
      {canReadWidgets ? (
        <ModulePageComposition actionTarget={target} moduleId="trackers" pageId="dashboard" title={title}>
          <div className="rounded-lg border border-dashed p-6 text-sm" role="status">
            <h2 className="font-medium">{t("trackers.page.emptyTitle", { defaultValue: "No trackers on this page" })}</h2>
            <p className="mt-1 text-muted-foreground">
              {t("trackers.page.emptyHint", { defaultValue: "Edit this page to add a saved KPI, chart, or table for the active company." })}
            </p>
          </div>
        </ModulePageComposition>
      ) : <p role="status" className="text-sm text-muted-foreground">
        {permissionsReady
          ? t("common.recordsDenied", { defaultValue: "You do not have access to these records." })
          : t("common.loading", { defaultValue: "Loading…" })}
      </p>}
    </div>
  )
}
