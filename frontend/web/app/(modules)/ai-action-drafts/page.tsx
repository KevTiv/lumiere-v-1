import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { sessionPermissionCheck } from "@/lib/session-permissions"
import { draftPermissions } from "@/lib/assistant-permissions"
import { getStdbSession } from "@/lib/api-session"
import { AiActionDraftsClient } from "./ai-action-drafts-client"

export const metadata: Metadata = {
  title: "AI Action Drafts",
}

export default async function AiActionDraftsPage() {
  const session = await getStdbSession()
  if (session?.organizationId && !draftPermissions(sessionPermissionCheck(session)).read) notFound()
  return <AiActionDraftsClient organizationId={session?.organizationId} />
}
