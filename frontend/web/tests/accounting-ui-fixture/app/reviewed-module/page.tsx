"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { reviewIntent, type ReviewRequest } from "../../../../lib/reviewed-action-intent"
import { moduleActions } from "../../../../lib/reviewed-module-actions"
import ReviewedModuleStep from "../../../../app/(modules)/reviewed-module-step"

const api = createLumiereApiClient({ baseUrl: "" })
const session = { identity: "ab".repeat(32), connected: true, organizationId: 7, companyIds: [4] }
const user = {
  id: session.identity, name: "Warehouse operator", email: "worker@example.test", roles: [],
  status: "active" as const, createdAt: "", updatedAt: "",
}

export default function ReviewedModuleFixture() {
  const [request, setRequest] = useState<ReviewRequest>()
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  const [client] = useState(() => new QueryClient())
  return <LumiereApiProvider client={api}>
    <QueryClientProvider client={client}>
      <ErpSessionProvider value={session}>
        <RBACProvider initialUser={user} initialPolicies={[
          { id: "read", subject: user.id, resource: "warehouse_task", action: "read", effect: "allow" },
          { id: "update", subject: user.id, resource: "warehouse_task", action: "update", effect: "allow" },
        ]}>
          <main data-hydrated={hydrated} className="mx-auto max-w-sm p-4">
            <form onSubmit={event => {
              event.preventDefault()
              const text = String(new FormData(event.currentTarget).get("message"))
              setRequest(reviewIntent(text, moduleActions.filter(a => a.module === "warehouse"))?.request)
            }}>
              <input aria-label="Operator message" name="message" />
            </form>
            <ReviewedModuleStep request={request} onRequestHandled={() => setRequest(undefined)}
              organizationId={7} companyId={4} actorIdentity={user.id} modules={["warehouse", "sales"]} />
          </main>
        </RBACProvider>
      </ErpSessionProvider>
    </QueryClientProvider>
  </LumiereApiProvider>
}
