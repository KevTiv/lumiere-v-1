"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createLumiereApiClient, LumiereApiProvider } from "@lumiere/api-client"
import { ErpSessionProvider } from "@lumiere/erp-session"
import { RBACProvider, useRBAC } from "@lumiere/ui/lib/rbac-context"
import { reviewIntent, type ReviewRequest } from "../../../../lib/reviewed-action-intent"
import { assistantAccess } from "../../../../lib/assistant-permissions"
import { reviewedActionsFor } from "../../../../lib/reviewed-module-actions"
import ReviewedModuleStep from "../../../../app/(modules)/reviewed-module-step"

const api = createLumiereApiClient({ baseUrl: "" })
const session = { identity: "ab".repeat(32), connected: true, organizationId: 7, companyIds: [4] }
const user = {
  id: session.identity, name: "Warehouse operator", email: "worker@example.test", roles: [],
  status: "active" as const, createdAt: "", updatedAt: "",
}

export default function ReviewedModuleFixture() {
  const [revoked, setRevoked] = useState(false)
  const [reviewer, setReviewer] = useState(false)
  const [client] = useState(() => new QueryClient())
  return <LumiereApiProvider client={api}>
    <QueryClientProvider client={client}>
      <ErpSessionProvider value={session}>
        <RBACProvider initialUser={user} initialPolicies={[
          { id: "workflows", subject: user.id, resource: "module:workflows", action: "read", effect: reviewer ? "allow" : "deny" },
          { id: "task-read", subject: user.id, resource: "workflow_task", action: "read", effect: "allow" },
          { id: "task-approve", subject: user.id, resource: "workflow_task", action: "approve", effect: reviewer ? "allow" : "deny" },
          { id: "inventory", subject: user.id, resource: "module:inventory", action: "read", effect: "allow" },
          { id: "read", subject: user.id, resource: "warehouse_task", action: "read", effect: "allow" },
          { id: "update", subject: user.id, resource: "warehouse_task", action: "update", effect: revoked ? "deny" : "allow" },
        ]}>
          <button type="button" onClick={() => setRevoked(value => !value)}>
            {revoked ? "Restore warehouse access" : "Revoke warehouse access"}
          </button>
          <button type="button" onClick={() => setReviewer(value => !value)}>
            {reviewer ? "Revoke workflow approval" : "Enable workflow approval"}
          </button>
          <ReviewPanel />
        </RBACProvider>
      </ErpSessionProvider>
    </QueryClientProvider>
  </LumiereApiProvider>
}

function ReviewPanel() {
  const [request, setRequest] = useState<ReviewRequest>()
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  const access = assistantAccess(useRBAC(), { actorId: user.id, organizationId: "7", companyId: "4" },
    { workspaceProfile: "full", firstOrgProfile: false, farmOperationsEnabled: false })
  const actions = reviewedActionsFor(access)
  return <main data-hydrated={hydrated} className="mx-auto max-w-sm p-4">
    <form onSubmit={event => {
      event.preventDefault()
      const text = String(new FormData(event.currentTarget).get("message"))
      setRequest(reviewIntent(text, actions)?.request)
    }}>
      <input aria-label="Operator message" name="message" />
    </form>
    <ReviewedModuleStep conversationKey="fixture-chat" key={access.authorizationKey} request={request} onRequestHandled={() => setRequest(undefined)}
      organizationId={7} companyId={4} actorIdentity={user.id} actions={actions} authorizationKey={access.authorizationKey} />
  </main>
}
