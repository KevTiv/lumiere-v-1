import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { WorkflowsClient } from "./workflows-client"

export const metadata: Metadata = {
  title: "Workflows",
}

const SSR_RESOURCES = ["workflows", "workflow-versions", "workflow-instances"] as const

export default async function WorkflowsPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <WorkflowsClient />
  }

  const [workflows, versions, instances] = await serverPrefetchQueryLists(
    session,
    SSR_RESOURCES,
  )

  return (
    <WorkflowsClient
      initialWorkflows={workflows}
      initialVersions={versions}
      initialInstances={instances}
      organizationId={session.organizationId}
    />
  )
}
