"use client"

import Link from "next/link"
import { useErpSession } from "@lumiere/erp-session"
import { useDocuments } from "@lumiere/query-hooks/hooks/documents"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { Button } from "@lumiere/ui/components/button"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"

import { DocumentTriagePanel } from "../document-triage-panel"

export default function DocumentTriagePage() {
  const { identity, organizationId } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const orgId = organizationId ? BigInt(organizationId) : 0n
  const ready = Boolean(identity && organizationId && companyId)
  const documentsQuery = useDocuments(orgId)

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title="Document triage"
        description="Inspect uploaded documents, verify extracted fields against live company records, and approve linked ERP drafts."
        breadcrumbs={[
          { label: "Documents", href: "/documents" },
          { label: "Document triage" },
        ]}
        secondaryAction={
          <Button
            variant="outline"
            size="sm"
            render={<Link href="/ai-harness/plans" />}
            nativeButton={false}
          >
            Reviewed plans
          </Button>
        }
      />

      {!ready ? (
        <ModuleDataNotice
          state={{
            status: "partial",
            message:
              "Select an operating company to triage uploaded documents.",
          }}
        />
      ) : documentsQuery.isPending ? (
        <PageSkeleton
          kind="workspace"
          aria-label="Loading company documents for triage…"
        />
      ) : documentsQuery.isError ? (
        <ModuleDataNotice
          state={{
            status: "error",
            message: "Company documents could not be loaded for triage.",
          }}
        />
      ) : (
        <DocumentTriagePanel
          organizationId={orgId}
          companyId={companyId ?? null}
          documents={
            (documentsQuery.data ?? []) as unknown as Record<string, unknown>[]
          }
          onCompleted={() => {
            void documentsQuery.refetch()
          }}
        />
      )}
    </div>
  )
}
