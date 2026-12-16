"use client"

import type { ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader } from "@lumiere/ui"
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

  return (
    <div className="min-w-0 space-y-5">
      <DashboardHeader title={t("nav.farmBatches")} />
      <div className={`${workspaceStyles.surface} space-y-3 p-4 text-sm`}>
        {status === "loading" ? <p role="status" className="text-muted-foreground">{t("batchFlow.loading")}</p>
          : status === "no-company" ? <p role="status" className="text-muted-foreground">{t("farmOperations.selectCompany")}</p>
          : wrongCompany ? <p role="status" className="text-muted-foreground">{t("farmOperations.switchCompany")}</p>
          : <p role="status" className="text-muted-foreground">{t("batchFlow.denied")}</p>}
      </div>
    </div>
  )
}
