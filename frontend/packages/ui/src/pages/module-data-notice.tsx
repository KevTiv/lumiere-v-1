"use client"

import { AlertCircle, AlertTriangle, ShieldAlert } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import type { ModuleDataState } from "../lib/module-data-state"
import { Button } from "../components/button"
import { cn } from "../lib/utils"

const noticeTone = {
  error: {
    container: "border-destructive/30 bg-destructive/5 text-foreground",
    iconClass: "text-destructive",
    Icon: AlertCircle,
  },
  partial: {
    container: "border-warning/35 bg-warning/8 text-foreground",
    iconClass: "text-warning",
    Icon: AlertTriangle,
  },
  denied: {
    container: "border-border bg-muted/40 text-muted-foreground",
    iconClass: "text-muted-foreground",
    Icon: ShieldAlert,
  },
} as const

export function ModuleDataNotice({ state }: { state?: ModuleDataState }) {
  const { t } = useTranslation()
  if (!state || state.status === "ready" || state.status === "loading") return null
  const status = state.status === "denied" ? "denied" : state.status === "partial" ? "partial" : "error"
  const { container, iconClass, Icon } = noticeTone[status]
  const message = state.message ?? (status === "denied"
    ? t("common.recordsDenied", { defaultValue: "You do not have access to these records." })
    : status === "partial"
      ? t("common.recordsPartial", { defaultValue: "Some records could not be refreshed. Displayed records may be out of date." })
      : t("common.recordsUnavailable", { defaultValue: "Records could not be loaded." }))

  return (
    <div
      role={status === "denied" ? "status" : "alert"}
      className={cn("flex items-start gap-3 rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding).5 text-sm", container)}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", iconClass)} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="leading-5">{message}</p>
        {state.onRetry && status !== "denied" && (
          <Button variant="outline" size="sm" onClick={state.onRetry}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        )}
      </div>
    </div>
  )
}
