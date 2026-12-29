"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { DashboardHeader, MissingOrganization, AiActionDraftCard, useRBAC } from "@lumiere/ui"
import { EmptyStateCard } from "@lumiere/ui/components/empty-state-card"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { HttpResponseError } from "@lumiere/api-client/response-error"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  aiActionDraftRowToPayload,
  useAiActionDraftInbox,
  useExpireAiActionDrafts,
} from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import type { ChatActionDraftPayload } from "@lumiere/ui"
import { assistantAllows, draftPermissions } from "@/lib/assistant-permissions"
import { useAssistantDraftActions } from "@/lib/use-assistant-draft-actions"
import { phCapture } from "@/lib/posthog-browser"
import { GitBranch } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"

function hasValidOrganizationId(value?: number): value is number {
  return value != null && value > 0
}

export function AiActionDraftsClient({ organizationId, draftId }: { organizationId?: number; draftId?: number }) {
  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />
  return <AiActionDraftsLoaded organizationId={organizationId} draftId={draftId} />
}

function AiActionDraftsLoaded({ organizationId, draftId }: { organizationId: number; draftId?: number }) {
  const session = useErpSession()
  const { identity, activeCompanyReady } = session
  const rbac = useRBAC()
  const { permissionsReady } = rbac
  const allows = assistantAllows(rbac, session.organizationId === organizationId ? identity : null)
  const access = draftPermissions(allows)
  const canReadWorkflows = allows("module:workflows", "read")
  const resolvedCompanyId = useOperatingCompanyId(organizationId)
  const operatingCompanyId = activeCompanyReady ? resolvedCompanyId : null
  const { read: canRead, review: canReview } = access
  const canLoad = canRead && Boolean(identity) && operatingCompanyId != null

  const scopeKey = JSON.stringify([identity, organizationId, operatingCompanyId])
  const inboxQuery = useAiActionDraftInbox(organizationId, canLoad, scopeKey, operatingCompanyId ?? undefined)
  const { mutate: expireStaleDrafts, isError: expiryFailed } = useExpireAiActionDrafts(organizationId, operatingCompanyId ?? 0)
  const [verifiedDrafts, setVerifiedDrafts] = useState<{ scopeKey: string; rows: Record<number, ChatActionDraftPayload> }>({
    scopeKey,
    rows: {},
  })

  useEffect(() => {
    if (!canReview || !canLoad || !inboxQuery.isSuccess) return
    expireStaleDrafts()
  }, [canReview, canLoad, inboxQuery.isSuccess, scopeKey, expireStaleDrafts])

  const displayDrafts = useMemo(() => {
    if (!canLoad || !inboxQuery.isSuccess) return []
    const drafts = new Map<number, ChatActionDraftPayload>()
    for (const row of inboxQuery.data) {
      if (String(row.companyId) !== String(operatingCompanyId)) continue
      const draft = aiActionDraftRowToPayload(row)
      drafts.set(draft.draftId, draft)
    }
    if (verifiedDrafts.scopeKey === scopeKey) {
      for (const observed of Object.values(verifiedDrafts.rows)) {
        drafts.set(observed.draftId, observed)
      }
    }
    return [...drafts.values()].filter(row => draftId == null || row.draftId === draftId).sort((a, b) => {
      if (a.elevated !== b.elevated) return a.elevated ? -1 : 1
      return b.draftId - a.draftId
    })
  }, [canLoad, inboxQuery.data, inboxQuery.isSuccess, operatingCompanyId, verifiedDrafts, scopeKey, draftId])

  const pendingCount = displayDrafts.filter((draft) => draft.status === "pending").length
  const accessDenied = inboxQuery.error instanceof HttpResponseError
    && [401, 403, 404].includes(inboxQuery.error.status)

  const rememberOutcome = (observed: ChatActionDraftPayload) => {
    // Pending drafts keep following the live inbox. Keep confirmed terminal
    // outcomes visible after the draft disappears from that inbox.
    if (!observed.status || observed.status === "pending") return
    setVerifiedDrafts((previous) => ({
      scopeKey,
      rows: { ...(previous.scopeKey === scopeKey ? previous.rows : {}), [observed.draftId]: observed },
    }))
  }

  const actions = useAssistantDraftActions(organizationId, operatingCompanyId, scopeKey, access,
    (observed, operation) => {
      if (operation === "approve" && observed.status === "approved") phCapture("ai_action_draft_approved", {
        reducer: observed.reducerName,
        draft_id: observed.draftId,
      })
      rememberOutcome(observed)
    })

  return (
    <div className="space-y-6" data-testid="module-view-ai-action-drafts">
      <DashboardHeader
        title="AI Action Approvals"
        description="Review pending AI-proposed ERP mutations before they execute. Elevated drafts require a different approver than the proposer."
      />

      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        {canLoad && inboxQuery.isSuccess ? (
          <span>
            {pendingCount} pending draft{pendingCount === 1 ? "" : "s"}
          </span>
        ) : null}
        {canLoad && inboxQuery.isFetching ? <Spinner aria-hidden="true" /> : null}
        {canRead && canReadWorkflows ? (
          <Link
            href="/workflows"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <GitBranch className="size-3.5" aria-hidden />
            Workflow definitions
          </Link>
        ) : null}
      </div>

      {!activeCompanyReady || permissionsReady !== true || (canLoad && inboxQuery.isPending) ? (
        <Skeleton className="h-28 w-full" aria-label="Loading approval inbox" />
      ) : !canRead || accessDenied ? (
        <ModuleDataNotice state={{ status: "denied", message: "You do not have access to AI action drafts." }} />
      ) : operatingCompanyId == null ? (
        <EmptyStateCard compact title="Choose a company to review its AI drafts" />
      ) : inboxQuery.isError ? (
        <ModuleDataNotice state={{ status: "error", message: "Unable to load the approval inbox.", onRetry: () => void inboxQuery.refetch() }} />
      ) : inboxQuery.isSuccess && displayDrafts.length === 0 ? (
        <EmptyStateCard
          compact
          title="No pending AI action drafts"
          description="Propose an action in the ERP Assistant to start a review."
        />
      ) : null}

      {canReview && canLoad && expiryFailed ? (
        <p role="alert" className="text-sm text-destructive">Unable to expire stale drafts.</p>
      ) : null}

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {displayDrafts.map((draft) => (
          <div key={draft.draftId} className="space-y-2" data-testid={`approval-draft-${draft.draftId}`}>
            {draft.workflowInstanceId && canReadWorkflows ? (
              <Link
                href={`/workflows?tab=instances&instance=${draft.workflowInstanceId}`}
                className="inline-flex text-xs text-primary hover:underline"
              >
                Workflow instance #{draft.workflowInstanceId}
              </Link>
            ) : null}
            <AiActionDraftCard
              draft={draft}
              reviewerIdentity={identity}
              scopeKey={identity ? scopeKey : undefined}
              {...actions}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
