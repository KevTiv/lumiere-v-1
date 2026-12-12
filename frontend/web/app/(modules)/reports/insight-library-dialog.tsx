"use client"

import { useId, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useAddWidgetToDashboard, type Dashboard, type DashboardWidget } from "@lumiere/query-hooks/hooks/reports"
import { Button } from "@lumiere/ui/components/button"
import { ErpModal, ModalStack } from "@lumiere/ui/components/erp-modal"
import { Label } from "@lumiere/ui/components/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { dashboardAudience } from "@/lib/dashboard-publication"
import { dashboardUsesWidget } from "@/lib/dashboard-record-scope"
import { QueryBuilder, type QueryBuilderStatus } from "./query-builder"
import { queryBuilderDraftFromWidget } from "./query-builder-definition"

interface InsightLibraryDialogProps {
  organizationId: bigint
  companyId: bigint
  widget: DashboardWidget
  dashboards: Dashboard[]
  dashboardState: ModuleDataState
  canDuplicate: boolean
  canAttach: boolean
  onClose: () => void
  onOpenDashboard: (id: string) => void
}

export function InsightLibraryDialog({
  organizationId,
  companyId,
  widget,
  dashboards,
  dashboardState,
  canDuplicate,
  canAttach,
  onClose,
  onOpenDashboard,
}: InsightLibraryDialogProps) {
  const { t } = useTranslation()
  const dashboardSelectId = useId()
  const [duplicating, setDuplicating] = useState(false)
  const [status, setStatus] = useState<QueryBuilderStatus | null>(null)
  const [targetDashboardId, setTargetDashboardId] = useState("")
  const attachWidget = useAddWidgetToDashboard(organizationId)
  const widgetId = String(widget.id)
  const name = String(widget.name ?? widgetId)
  const draft = canDuplicate ? queryBuilderDraftFromWidget(widget) : null
  const copyDraft =
    duplicating && draft
      ? { ...draft, name: t("reports.insightLibrary.copyName", { name }) }
      : null
  const linkedDashboards = dashboards.filter((dashboard) =>
    dashboardUsesWidget(dashboard, widgetId),
  )
  const availableDashboards =
    canAttach && dashboardState.status === "ready"
      ? dashboards.filter(
          (dashboard) => !dashboardUsesWidget(dashboard, widgetId) && dashboardAudience(dashboard as unknown as Record<string, unknown>),
        )
      : []
  const targetDashboard = availableDashboards.find(
    (dashboard) => String(dashboard.id) === targetDashboardId,
  )
  const attachToDashboard = () => {
    if (!targetDashboard || attachWidget.isPending) return
    attachWidget.mutate(
      { dashboardId: targetDashboardId, widgetId },
      {
        onSuccess: () => setTargetDashboardId(""),
      },
    )
  }

  return (
    <ErpModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      size={copyDraft ? "review" : "form"}
      title={copyDraft ? t("reports.insightLibrary.duplicate") : name}
      description={copyDraft ? name : t("reports.insightLibrary.whereUsed")}
      actions={
        !copyDraft && draft ? (
          <Button type="button" onClick={() => setDuplicating(true)}>
            {t("reports.insightLibrary.duplicate")}
          </Button>
        ) : undefined
      }
    >
      {copyDraft ? (
        <QueryBuilder
          organizationId={organizationId}
          companyId={companyId}
          dashboards={canAttach ? dashboards : []}
          initialDraft={copyDraft}
          status={status}
          onStatusChange={setStatus}
        />
      ) : (
        <ModalStack spacing="compact">
          {dashboardState.status === "loading" && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          )}
          {dashboardState.status !== "ready" ? (
            <ModuleDataNotice state={dashboardState} />
          ) : linkedDashboards.length > 0 ? (
            <ul className="space-y-2">
              {linkedDashboards.map((dashboard) => (
                <li key={String(dashboard.id)}>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto max-w-full whitespace-normal text-left"
                    onClick={() => onOpenDashboard(String(dashboard.id))}
                  >
                    {String(dashboard.name ?? dashboard.id)}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("reports.insightLibrary.noDashboards")}
            </p>
          )}
          {availableDashboards.length > 0 && (
            <div className="space-y-2 border-t pt-3">
              <Label htmlFor={dashboardSelectId}>
                {t("reports.queryBuilder.attachDashboard")}
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select
                  value={targetDashboard ? targetDashboardId : ""}
                  disabled={attachWidget.isPending}
                  onValueChange={(value) => {
                    setTargetDashboardId(value)
                    attachWidget.reset()
                  }}
                >
                  <SelectTrigger
                    id={dashboardSelectId}
                    className="min-w-0 flex-1"
                  >
                    <SelectValue
                      placeholder={t("reports.insightLibrary.selectDashboard")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {availableDashboards.map((dashboard) => (
                      <SelectItem
                        key={String(dashboard.id)}
                        value={String(dashboard.id)}
                      >
                        {String(dashboard.name ?? dashboard.id)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!targetDashboard || attachWidget.isPending}
                  onClick={attachToDashboard}
                >
                  {t("reports.actions.addWidget")}
                </Button>
              </div>
            </div>
          )}
          {attachWidget.error && (
            <p role="alert" className="text-sm text-destructive">
              {attachWidget.error.message}
            </p>
          )}
        </ModalStack>
      )}
    </ErpModal>
  )
}
