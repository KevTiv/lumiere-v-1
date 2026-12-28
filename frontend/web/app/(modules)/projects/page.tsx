import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverFetchQueryListState, serverPrefetchQueryLists } from "@/lib/server-query"
import { ProjectsClient } from "./projects-client"

export const metadata: Metadata = {
  title: "Projects",
}

const SSR_RESOURCES = [
  "projects",
  "tasks",
  "timesheets",
  "pricelists",
] as const

export default async function ProjectsPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <ProjectsClient />
  }

  const [records, contactsState] = await Promise.all([
    serverPrefetchQueryLists(session, SSR_RESOURCES),
    serverFetchQueryListState(session, "contacts"),
  ])
  const [projects, tasks, timesheets, pricelists] = records

  return (
    <ProjectsClient
      initialProjects={projects}
      initialTasks={tasks}
      initialTimesheets={timesheets}
      initialPricelists={pricelists}
      initialContactsState={contactsState}
      organizationId={session.organizationId}
    />
  )
}
