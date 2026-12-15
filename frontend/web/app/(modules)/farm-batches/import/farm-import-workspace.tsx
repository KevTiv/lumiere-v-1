"use client"

import Link from "next/link"

import { useTranslation } from "@lumiere/i18n"
import { useSearchParams } from "next/navigation"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { pinnedSourceReview } from "@lumiere/query-hooks/hooks/source-review-navigation"
import { DashboardHeader } from "@lumiere/ui"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { DataImportWorkspace } from "@/lib/data-import-workspace"
import { ImportReviewPanel } from "@/lib/import-review-workspace"
import { farmBatchPath } from "../farm-batch-model"
import { FarmOperationsGate } from "../farm-operations-gate"

export function FarmImportWorkspace({ organizationId }: { organizationId?: number }) {
  const search = useSearchParams()
  const companyId = useOperatingCompanyId(organizationId)
  const expectedCompany = search.get("sourceReviewCompany") ?? search.get("companyId")

  return (
    <FarmOperationsGate organizationId={organizationId} expectedCompany={expectedCompany}>
      {organizationId && companyId ? <FarmImportContent organizationId={organizationId} companyId={companyId} /> : null}
    </FarmOperationsGate>
  )
}

function FarmImportContent({ organizationId, companyId }: { organizationId: number; companyId: number }) {
  const search = useSearchParams()
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const company = String(companyId)
  const pinned = pinnedSourceReview(search.toString(), company)
  const pageTitle = pinned
    ? t("farmBatches.farmEventSourceReview")
    : t("farmBatches.importFarmBatchEvents")
  const breadcrumbs = [
    { label: t("farmBatches.farmBatches"), href: farmBatchPath },
    { label: pageTitle },
  ]
  if (search.has("sourceReview") && !pinned)
    return (
      <div className="min-w-0 space-y-5">
        <DashboardHeader title={pageTitle} breadcrumbs={breadcrumbs} />
        <p role="status" className={`${workspaceStyles.surface} p-4 text-sm text-muted-foreground`}>
          {t("farmBatches.theFarmSourceReviewLinkIsIncomplete")}
        </p>
      </div>
    )
  if (!pinned && !checkPermission("farm_batch", "create").allowed)
    return (
      <div className="min-w-0 space-y-5">
        <DashboardHeader title={pageTitle} breadcrumbs={breadcrumbs} />
        <p role="status" className={`${workspaceStyles.surface} p-4 text-sm text-muted-foreground`}>
          {t("farmBatches.farmBatchCreationAccessIsRequiredTo")}
        </p>
      </div>
    )

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <Link className="text-sm text-primary underline underline-offset-4" href={farmBatchPath}>
        {t("farmBatches.farmBatches")}
      </Link>
      <DashboardHeader
        breadcrumbs={breadcrumbs}
        title={pageTitle}
        description={pinned
          ? t("farmBatches.reviewTheSavedSourceRowAndDecision")
          : t("farmBatches.saveACSVOrExcelSourceAnd")}
      />
      {pinned ? (
        <ImportReviewPanel
          organizationId={organizationId}
          companyId={companyId}
          initialId={pinned.batchId}
          allowedReviewIds={[pinned.batchId]}
          allowUpload={false}
          allowImport={false}
          onContinue={() => undefined}
        />
      ) : (
        <DataImportWorkspace
          organizationId={organizationId}
          preparationTarget="farm_event"
          urlSearch={search.toString()}
        />
      )}
    </div>
  )
}
