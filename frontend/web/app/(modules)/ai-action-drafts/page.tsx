import { notFound } from "next/navigation"
import { sessionAllowsPermission } from "@/lib/session-permissions"
import { getStdbSession } from "@/lib/api-session"
import { AiActionDraftsClient } from "./ai-action-drafts-client"

export default async function AiActionDraftsPage() {
  const session = await getStdbSession()
  if (session?.organizationId && !sessionAllowsPermission(session, "ai_action_draft", "read")) notFound()
  return <AiActionDraftsClient organizationId={session?.organizationId} />
}
