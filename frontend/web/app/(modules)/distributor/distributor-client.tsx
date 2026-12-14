"use client"

import { useTranslation } from "@lumiere/i18n"

import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader, MissingOrganization, usePermission } from "@lumiere/ui"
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
  const canRead = usePermission("module:inventory", "read").allowed
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()

  if (!organizationId) return <MissingOrganization />
  const hasCompany = companyId > 0n
  const ready = activeCompanyReady && hasCompany && canRead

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
          {!activeCompanyReady ? (
            <Skeleton className="h-24 w-full" aria-label={t("distributor.loading")} />
          ) : !hasCompany ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{t("distributor.select")}</EmptyTitle>
                <EmptyDescription>{t("distributor.selectHint")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : !canRead ? (
            <ModuleDataNotice state={{ status: "denied" }} />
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
