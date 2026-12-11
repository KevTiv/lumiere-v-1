"use client"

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
        title: enabled ? "Disable pack failed" : "Enable pack failed",
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <main
      className="flex w-full min-w-0 flex-col gap-4 p-4 md:p-6"
      data-testid="module-view-distributor"
      data-hydrated={packReady ? "true" : "false"}
    >
      <DashboardHeader
        title="Distributor"
        secondaryAction={compositionSlot}
        description="Review order-to-cash exceptions for the active company."
      />
      <OperationalPageComposition moduleId="distributor" title="Distributor" actionTarget={compositionTarget}>
        <div className="min-w-0 space-y-4">
          {!activeCompanyReady || (hasCompany && packRead.state.status === "loading") ? (
            <Skeleton className="h-24 w-full" aria-label="Loading distributor workspace" />
          ) : !hasCompany ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>Select a company</EmptyTitle>
                <EmptyDescription>Choose an operating company to open Distributor.</EmptyDescription>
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
                    <span>Distributor workspace</span>
                    <Badge variant={enabled ? "default" : "secondary"}>{enabled ? "Enabled" : "Not enabled"}</Badge>
                  </CardTitle>
                  <CardDescription>Company-scoped sales, delivery, invoice and credit follow-up.</CardDescription>
                </div>
                {canWriteCompany && (
                  <CardAction>
                    <Button size="sm" variant={enabled ? "outline" : "default"} disabled={setPack.isPending} onClick={toggle}>
                      {enabled ? "Disable pack" : "Enable pack"}
                    </Button>
                  </CardAction>
                )}
              </CardHeader>
              {!enabled && (
                <CardContent>
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><StoreIcon /></EmptyMedia>
                      <EmptyTitle>Distributor pack is disabled</EmptyTitle>
                      <EmptyDescription>
                        {canWriteCompany
                          ? "Enable the pack for this company to open its Distributor worklist."
                          : "A company administrator can enable the Distributor worklist."}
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
