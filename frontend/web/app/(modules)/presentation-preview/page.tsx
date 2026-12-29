import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { getBrowserStdbSession } from "@/lib/browser-session"
import { PreviewComposer } from "./preview-composer"

export const metadata: Metadata = {
  title: "Page Preview",
}

export default async function PresentationPreviewPage() {
  const session = await getBrowserStdbSession()
  if (!session?.organizationId) notFound()

  // Use the same capability read as the composer. It checks Accounting
  // read grants and field projections on the authorizing server.
  const base = resolveApiServerBaseUrl()
  const response = base ? await fetch(`${base}/v1/presentation/preview`, {
    cache: "no-store",
    headers: {
      authorization: `Bearer ${session.stdbToken}`,
      "x-stdb-identity": session.identityHex,
    },
  }).catch(() => null) : null
  if (response?.status === 401 || response?.status === 403) notFound()
  if (!response?.ok) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title="Module preview" />
        <div
          role="alert"
          className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/10 px-(--panel-padding) py-(--item-padding) text-sm text-foreground"
        >
          Module preview is temporarily unavailable.
        </div>
      </div>
    )
  }

  return <PreviewComposer organizationId={session.organizationId} />
}
