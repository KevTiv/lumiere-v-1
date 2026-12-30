"use client"

import type { ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader } from "@lumiere/ui"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { useFarmOperationsAvailability } from "@/lib/use-farm-operations-enabled"

export function FarmOperationsGate({
  organizationId,
  expectedCompany,
  children,
}: {
  organizationId?: number
  expectedCompany?: string | null
  children: ReactNode
}) {
  const { t } = useTranslation()
  const companyId = useOperatingCompanyId(organizationId)
  const { status } = useFarmOperationsAvailability(companyId)
  const wrongCompany = companyId !== null && expectedCompany != null && expectedCompany !== String(companyId)

  if (status === "enabled" && !wrongCompany) return children
  if (status === "loading") return <PageSkeleton kind="workspace" aria-label={t("batchFlow.loading")} />

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader title={t("nav.farmBatches")} />
      <div className={`${workspaceStyles.surface} space-y-3 p-(--panel-padding) text-sm`}>
        {status === "no-company" ? <p role="status" className="text-muted-foreground">{t("farmOperations.selectCompany")}</p>
          : wrongCompany ? <p role="status" className="text-muted-foreground">{t("farmOperations.switchCompany")}</p>
          : <p role="status" className="text-muted-foreground">{t("batchFlow.denied")}</p>}
      </div>
    </div>
  )
}
