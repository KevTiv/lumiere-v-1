import Link from "next/link"
import { notFound } from "next/navigation"
import { getStdbSession } from "@/lib/api-session"
import { sessionPermissionCheck } from "@/lib/session-permissions"
import { draftPermissions } from "@/lib/assistant-permissions"
import { AiActionDraftsClient } from "../ai-action-drafts/ai-action-drafts-client"
import { FormalWork } from "../formalities/work-list"
import { ApprovalsClient } from "./approvals-client"

export default async function ApprovalsPage({ searchParams }: {
  searchParams: Promise<{ view?: string; draft?: string }>
}) {
  const [session, query] = await Promise.all([getStdbSession(), searchParams])
  if (query.view === "ai-drafts") {
    if (!session?.organizationId || !draftPermissions(sessionPermissionCheck(session)).read) notFound()
    const draftId = query.draft == null ? undefined : Number(query.draft)
    if (draftId != null && (!Number.isSafeInteger(draftId) || draftId <= 0 || String(draftId) !== query.draft)) notFound()
    return <>
      <Link href="/approvals" className="text-sm text-primary hover:underline">All approvals</Link>
      <AiActionDraftsClient organizationId={session.organizationId} draftId={draftId} />
    </>
  }
  return (
    <>
      <FormalWork view="approvals" />
      <ApprovalsClient organizationId={session?.organizationId} />
    </>
  )
}
