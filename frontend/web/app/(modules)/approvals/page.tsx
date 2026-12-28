import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getStdbSession } from "@/lib/api-session"
import { sessionPermissionCheck } from "@/lib/session-permissions"
import { draftPermissions } from "@/lib/assistant-permissions"
import { FormalWork } from "../formalities/work-list"
import { ApprovalsClient } from "./approvals-client"

export const metadata: Metadata = {
  title: "Approvals",
}

export default async function ApprovalsPage({ searchParams }: {
  searchParams: Promise<{ view?: string; draft?: string }>
}) {
  const [session, query] = await Promise.all([getStdbSession(), searchParams])
  if (query.view === "ai-drafts") {
    if (!session?.organizationId || !draftPermissions(sessionPermissionCheck(session)).read) notFound()
    const draftId = query.draft == null ? undefined : Number(query.draft)
    if (draftId != null && (!Number.isSafeInteger(draftId) || draftId <= 0 || String(draftId) !== query.draft)) notFound()
    return (
      <ApprovalsClient
        organizationId={session.organizationId}
        initialView="ai-drafts"
        draftId={draftId}
      />
    )
  }
  return (
    <>
      <FormalWork view="approvals" />
      <ApprovalsClient organizationId={session?.organizationId} />
    </>
  )
}
