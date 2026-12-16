"use client"
import { i18n, useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader, MissingOrganization, useRBAC } from "@lumiere/ui"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { OperationalPageComposition } from "../../../components/operational-page-composition"
import { DistributorWorklist } from "./distributor-worklist"

export function DistributorClient() {
  const { t } = useTranslation()
  const { organizationId, activeCompanyReady } = useErpSession()
  const companyId = useOperatingCompanyBigInt(organizationId) ?? 0n
  const { checkPermission, permissionsReady } = useRBAC()
  const canRead = checkPermission("module:inventory", "read").allowed
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()

  if (!organizationId) return <MissingOrganization />
  const hasCompany = companyId > 0n
  const ready = activeCompanyReady && (!hasCompany || permissionsReady !== false)

  return (
    <main
      className="flex w-full min-w-0 flex-col gap-(--section-gap) p-(--panel-padding) md:p-(--group-gap)"
      data-testid="module-view-distributor"
      data-hydrated={ready ? "true" : "false"}
    >
      <DashboardHeader
        title={t("distributor.title")}
        secondaryAction={compositionSlot}
        description={t("distributor.description")}
      />
      <OperationalPageComposition moduleId="distributor" title={t("distributor.title")} actionTarget={compositionTarget}>
        <div className="min-w-0 space-y-(--section-gap)">
          {!ready ? (
            <Skeleton className="h-24 w-full" aria-label={t("distributor.loading")} />
          ) : !hasCompany ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{t("distributor.select")}</EmptyTitle>
                <EmptyDescription>{t("distributor.selectHint")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : !canRead ? (
            <div data-testid="distributor-o2c-denied">
              <ModuleDataNotice state={{ status: "denied", message: t("distributor.denied") }} />
            </div>
          ) : (
            <DistributorWorklist
              key={`${organizationId}:${companyId}`}
              organizationId={BigInt(organizationId)}
              companyId={companyId}
            />
          )}
        </div>
      </OperationalPageComposition>
    </main>
  )
}
