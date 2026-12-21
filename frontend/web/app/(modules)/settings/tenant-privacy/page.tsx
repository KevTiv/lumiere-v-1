import { notFound } from "next/navigation"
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
    <div className="space-y-3">
      {unavailable && <p role="status">The company list is unavailable for user access previews.</p>}
      <TenantPrivacyPanel key={session.organizationId} organizationId={String(session.organizationId)} companies={unavailable ? [] : companies.rows.map(({ id, name }) => ({ id, name }))} />
    </div>
  )
}
