import type { Metadata } from "next"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { PosClient } from "./pos-client"

export const metadata: Metadata = {
  title: "Point of Sale",
}

const SSR_RESOURCES = [
  "products",
  "pos-terminals",
  "pos-configs",
  "pos-sessions",
] as const

export default async function PosPage() {
  const session = await getStdbSession()
  if (!session?.organizationId) {
    return <PosClient />
  }

  const [products, terminals, configs, sessions] = await serverPrefetchQueryLists(
    session,
    SSR_RESOURCES,
  )

  return (
    <PosClient
      initialProducts={products}
      initialTerminals={terminals}
      initialConfigs={configs}
      initialSessions={sessions}
      organizationId={session.organizationId}
    />
  )
}
