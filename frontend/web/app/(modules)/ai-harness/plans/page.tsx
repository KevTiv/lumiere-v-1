"use client"

import Link from "next/link"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Button } from "@lumiere/ui/components/button"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"

import { ReviewedPlanPanel } from "../../../../components/reviewed-plan-panel"

export default function ReviewedPlansPage() {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const ready = Boolean(identity && organizationId && companyId)

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title="Reviewed plans"
        description="Review multi-step ERP proposals, resolve scoped choices, approve write checkpoints, and verify authoritative receipts."
        breadcrumbs={[
          { label: "AI Harness", href: "/ai-harness" },
          { label: "Reviewed plans" },
        ]}
        secondaryAction={
          <Button
            variant="outline"
            size="sm"
            render={<Link href="/documents/triage" />}
            nativeButton={false}
          >
            Document triage
          </Button>
        }
      />

      {!ready ? (
        <ModuleDataNotice
          state={{
            status: "partial",
            message:
              "Select an operating company to view and approve reviewed plans.",
          }}
        />
      ) : (
        <ReviewedPlanPanel companyId={companyId ?? null} />
      )}
    </div>
  )
}
