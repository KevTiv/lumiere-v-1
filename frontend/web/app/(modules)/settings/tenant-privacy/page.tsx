import { notFound } from "next/navigation"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { getBrowserStdbSession } from "@/lib/browser-session"
import { serverFetchQueryListState } from "@/lib/server-query"
import { sessionAllowsPermission } from "@/lib/session-permissions"
import { TenantPrivacyPanel } from "../../ai-harness/tenant-privacy-panel"

export const metadata = { title: "Tenant AI privacy" }

export default async function TenantPrivacySettingsPage() {
  const session = await getBrowserStdbSession()
  if (!session?.organizationId || !sessionAllowsPermission(session, "organization", "write")) notFound()

  const companies = await serverFetchQueryListState(session, "companies")
  const unavailable = companies.status === "denied" || companies.status === "unavailable"
  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader
        title="Tenant AI privacy"
        description="Manage AI privacy controls, redaction rules, and user access previews."
        breadcrumbs={[
          { label: "Settings", href: "/settings" },
          { label: "Tenant AI privacy" },
        ]}
      />
      {unavailable && (
        <p
          role="status"
          className="rounded-(--panel-radius) border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-foreground"
        >
          The company list is unavailable for user access previews.
        </p>
      )}
      <TenantPrivacyPanel
        key={session.organizationId}
        organizationId={String(session.organizationId)}
        companies={unavailable ? [] : companies.rows.map(({ id, name }) => ({ id, name }))}
        hideTitle
      />
    </div>
  )
}
