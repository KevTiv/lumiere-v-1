import type { Metadata } from "next"
import { PageChangesetInsights } from "../../../components/changeset-insights"
import { FormalWork } from "../formalities/work-list"
import { getStdbSession } from "@/lib/api-session"
import { serverFetchQueryListState } from "@/lib/server-query"
import { OverviewClient } from "./overview-client"

export const metadata: Metadata = {
  title: "Overview",
}

export default async function OverviewPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return (
      <>
        <FormalWork view="overview" />
        <OverviewClient />
      </>
    )
  }

  const [orders, tasks, projects, purchaseOrders, contacts] = await Promise.all([
    serverFetchQueryListState(session, "sale-orders"),
    serverFetchQueryListState(session, "tasks"),
    serverFetchQueryListState(session, "projects"),
    serverFetchQueryListState(session, "purchase-orders"),
    serverFetchQueryListState(session, "contacts"),
  ])

  const initialResourceStates = {
    "sale-orders": orders,
    tasks,
    projects,
    "purchase-orders": purchaseOrders,
    contacts,
  }

  return (
    <>
      <FormalWork view="overview" />
      <PageChangesetInsights organizationId={session.organizationId} surface="overview" />
      <OverviewClient
        organizationId={session.organizationId}
        initialResourceStates={initialResourceStates}
        initialOrders={
          orders.status === "ready" || orders.status === "empty" ? orders.rows : undefined
        }
        initialTasks={tasks.status === "ready" || tasks.status === "empty" ? tasks.rows : undefined}
        initialProjects={
          projects.status === "ready" || projects.status === "empty" ? projects.rows : undefined
        }
        initialPurchaseOrders={
          purchaseOrders.status === "ready" || purchaseOrders.status === "empty"
            ? purchaseOrders.rows
            : undefined
        }
        initialContacts={
          contacts.status === "ready" || contacts.status === "empty" ? contacts.rows : undefined
        }
      />
    </>
  )
}
