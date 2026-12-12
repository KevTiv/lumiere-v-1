"use client"

import { useTranslation } from "@lumiere/i18n"

import { StoreIcon } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { useCompanyVerticalPacks, useSetCompanyVerticalPack } from "@lumiere/query-hooks/hooks/organization-company"
import { useOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { DashboardHeader, MissingOrganization, usePermission } from "@lumiere/ui"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { OperationalPageComposition } from "../../../components/operational-page-composition"
import { DistributorWorklist } from "./distributor-worklist"

const packKey = "distributor_wholesaler"

export function DistributorClient() {
  const { t } = useTranslation()
  const { organizationId, activeCompanyReady } = useErpSession()
  const companyId = useOperatingCompanyBigInt(organizationId) ?? 0n
  const packRead = moduleCollection(useCompanyVerticalPacks(companyId))
  const setPack = useSetCompanyVerticalPack()
  const canWriteCompany = usePermission("company", "write").allowed
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()

  if (!organizationId) return <MissingOrganization />
  const hasCompany = companyId > 0n
  const packReady = activeCompanyReady && hasCompany && packRead.state.status === "ready"
  const enabled = packReady && packRead.rows.some((pack) =>
    String(pack.companyId) === String(companyId) && pack.packKey === packKey && pack.enabled,
  )
  const toggle = async () => {
    try {
      await setPack.mutateAsync({ companyId, organizationId, packKey, enabled: !enabled })
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: enabled ? t("distributor.disableFailed") : t("distributor.enableFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <main
      className="flex w-full min-w-0 flex-col gap-(--section-gap) p-(--panel-padding) md:p-(--group-gap)"
      data-testid="module-view-distributor"
      data-hydrated={packReady ? "true" : "false"}
    >
      <DashboardHeader
        title={t("distributor.title")}
        secondaryAction={compositionSlot}
        description={t("distributor.description")}
      />
      <OperationalPageComposition moduleId="distributor" title={t("distributor.title")} actionTarget={compositionTarget}>
        <div className="min-w-0 space-y-(--section-gap)">
          {!activeCompanyReady || (hasCompany && packRead.state.status === "loading") ? (
            <Skeleton className="h-24 w-full" aria-label={t("distributor.loading")} />
          ) : !hasCompany ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{t("distributor.select")}</EmptyTitle>
                <EmptyDescription>{t("distributor.selectHint")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ModuleDataNotice state={packRead.state} />
          )}
          {packReady && (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span>{t("distributor.workspace")}</span>
                    <Badge variant={enabled ? "default" : "secondary"}>{enabled ? t("distributor.enabled") : t("distributor.disabled")}</Badge>
                  </CardTitle>
                  <CardDescription>{t("distributor.scope")}</CardDescription>
                </div>
                {canWriteCompany && (
                  <CardAction>
                    <Button size="sm" variant={enabled ? "outline" : "default"} disabled={setPack.isPending} onClick={toggle}>
                      {enabled ? t("distributor.disable") : t("distributor.enable")}
                    </Button>
                  </CardAction>
                )}
              </CardHeader>
              {!enabled && (
                <CardContent>
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><StoreIcon /></EmptyMedia>
                      <EmptyTitle>{t("distributor.packDisabled")}</EmptyTitle>
                      <EmptyDescription>
                        {canWriteCompany
                          ? t("distributor.enableHint")
                          : t("distributor.adminHint")}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </CardContent>
              )}
            </Card>
          )}
          {enabled && (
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
