"use client"
import { useTranslation } from "@lumiere/i18n"


import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader, MissingOrganization, AiActionDraftCard, useRBAC } from "@lumiere/ui"
import { EmptyStateCard } from "@lumiere/ui/components/empty-state-card"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { HttpResponseError } from "@lumiere/api-client/response-error"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  aiActionDraftRowToPayload,
  fetchAiActionDraftPayload,
  useAiActionDraftInbox,
  useApproveAiActionDraft,
  useExpireAiActionDrafts,
  useRejectAiActionDraft,
  useUpdateAiActionDraftParams,
} from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import type { ChatActionDraftPayload } from "@lumiere/ui"
import { phCapture } from "@/lib/posthog-browser"
import { GitBranch, Loader2 } from "lucide-react"

function hasValidOrganizationId(value?: number): value is number {
  return value != null && value > 0
}

export function AiActionDraftsClient({ organizationId }: { organizationId?: number }) {
  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />
  return <AiActionDraftsLoaded organizationId={organizationId} />
}

function AiActionDraftsLoaded({ organizationId }: { organizationId: number }) {
  const { t } = useTranslation()
  const { identity, activeCompanyReady } = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const resolvedCompanyId = useOperatingCompanyId(organizationId)
  const operatingCompanyId = activeCompanyReady ? resolvedCompanyId : null
  const canRead = permissionsReady === true && checkPermission("ai_action_draft", "read").allowed
  const canReview = canRead && checkPermission("ai_action_draft", "write").allowed
  const canLoad = canRead && Boolean(identity) && operatingCompanyId != null

  const scopeKey = JSON.stringify([identity, organizationId, operatingCompanyId])
  const inboxQuery = useAiActionDraftInbox(organizationId, canLoad, scopeKey, operatingCompanyId ?? undefined)
  const { mutate: expireStaleDrafts, isError: expiryFailed } = useExpireAiActionDrafts(organizationId, operatingCompanyId ?? 0)
  const approveDraft = useApproveAiActionDraft(organizationId, operatingCompanyId ?? 0)
  const rejectDraft = useRejectAiActionDraft(organizationId, operatingCompanyId ?? 0)
  const updateDraft = useUpdateAiActionDraftParams(organizationId, operatingCompanyId ?? 0)

  const currentScope = useRef(scopeKey)
  currentScope.current = scopeKey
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
    return [...drafts.values()].sort((a, b) => {
      if (a.elevated !== b.elevated) return a.elevated ? -1 : 1
      return b.draftId - a.draftId
    })
  }, [canLoad, inboxQuery.data, inboxQuery.isSuccess, operatingCompanyId, verifiedDrafts, scopeKey])

  const pendingCount = displayDrafts.filter((draft) => draft.status === "pending").length
  const accessDenied = inboxQuery.error instanceof HttpResponseError
    && [401, 403, 404].includes(inboxQuery.error.status)

  const rememberOutcome = (observed: ChatActionDraftPayload) => {
    if (currentScope.current !== scopeKey || observed.companyId !== operatingCompanyId) return
    // Pending drafts keep following the live inbox. Keep confirmed terminal
    // outcomes visible after the draft disappears from that inbox.
    if (!observed.status || observed.status === "pending") return
    setVerifiedDrafts((previous) => ({
      scopeKey,
      rows: { ...(previous.scopeKey === scopeKey ? previous.rows : {}), [observed.draftId]: observed },
    }))
  }

  return (
    <div className="space-y-6" data-testid="module-view-ai-action-drafts">
      <DashboardHeader
        title={t("ai-action-drafts.aiActionDraftsClient.aIActionApprovals")}
        description={t("ai-action-drafts.aiActionDraftsClient.reviewPendingAIProposedERPMutationsBeforeTheyExecuteElevatedDrafts")}
      />

      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        {canLoad && inboxQuery.isSuccess ? (
          <span>
            {pendingCount} pending draft{pendingCount === 1 ? "" : "s"}
          </span>
        ) : null}
        {canLoad && inboxQuery.isFetching ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {canRead && checkPermission("module:workflows", "read").allowed ? (
          <Link
            href="/workflows"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            <GitBranch className="size-3.5" aria-hidden />
            {t("approvals.approvalsClient.workflowDefinitions")}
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
          <div key={draft.draftId} className="space-y-2">
            {draft.workflowInstanceId && checkPermission("module:workflows", "read").allowed ? (
              <Link
                href={`/workflows?tab=instances&instance=${draft.workflowInstanceId}`}
                className="inline-flex text-xs text-primary hover:underline"
              >
                {t("ai-action-drafts.aiActionDraftsClient.workflowInstance")}{draft.workflowInstanceId}
              </Link>
            ) : null}
            <AiActionDraftCard
              draft={draft}
              reviewerIdentity={identity}
              scopeKey={identity ? scopeKey : undefined}
              onRefresh={async (nextDraft) => {
                if (!operatingCompanyId) throw new Error("Choose a company before checking the draft")
                const observed = await fetchAiActionDraftPayload(organizationId, operatingCompanyId, nextDraft.draftId)
                if (currentScope.current !== scopeKey) throw new Error("The company changed. Reopen the draft.")
                rememberOutcome(observed)
                return observed
              }}
              onApprove={canReview ? async (nextDraft) => {
                const observed = await approveDraft.mutateAsync({
                  draftId: nextDraft.draftId,
                  companyId: nextDraft.companyId ?? draft.companyId,
                })
                if (currentScope.current !== scopeKey) return
                if (observed.status === "approved") phCapture("ai_action_draft_approved", {
                  reducer: nextDraft.reducerName,
                  draft_id: nextDraft.draftId,
                })
                rememberOutcome(observed)
                return observed
              } : undefined}
              onReject={canReview ? async (nextDraft, reason) => {
                const observed = await rejectDraft.mutateAsync({
                  draftId: nextDraft.draftId,
                  reason,
                  companyId: nextDraft.companyId ?? draft.companyId,
                })
                rememberOutcome(observed)
                return observed
              } : undefined}
              onUpdateDraft={canReview ? async (nextDraft) => {
                const observed = await updateDraft.mutateAsync({
                  draftId: nextDraft.draftId,
                  paramsJson: JSON.stringify(nextDraft.paramsJson),
                  summary: nextDraft.summary,
                  companyId: nextDraft.companyId ?? draft.companyId,
                })
                rememberOutcome(observed)
                return observed
              } : undefined}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
