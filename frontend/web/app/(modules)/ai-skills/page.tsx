import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { sessionAllowsPermission } from "@/lib/session-permissions"
import { getStdbSession } from "@/lib/api-session"
import { AiSkillsClient } from "./ai-skills-client"

export const metadata: Metadata = {
  title: "AI Skills",
}

export default async function AiSkillsPage() {
  const session = await getStdbSession()
  if (session?.organizationId && !sessionAllowsPermission(session, "ai_skill", "read")) notFound()
  return <AiSkillsClient organizationId={session?.organizationId} />
}
