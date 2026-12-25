"use client"

import type { ReactNode } from "react"
import dynamic from "next/dynamic"
import { Button } from "@lumiere/ui/components/button"
import type { AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import type { GuideDocument, GuideDraft, OpenGuideRequest } from "@lumiere/ui/lib/assistant-guide-types"
import { guideRequestInScope } from "@/lib/assistant-guides"
import { AssistantGuideHost } from "../../../components/assistant-guide-host"
import { AssistantDiscountComparison } from "../../../components/assistant-discount-comparison"
import { DocumentViewerDialog } from "../../../components/document-viewer-dialog"
import { LocalRunnerControls, type RunnerView } from "@/lib/local-runner-controls"
import type { RunnerReceipt } from "@/lib/local-runner-state"
import type { discoverRunners } from "@/lib/local-runner-client"
import type { ReviewRequest } from "../../../lib/reviewed-action-intent"
import type { reviewedActionsFor } from "../../../lib/reviewed-module-actions"
import ReviewedModuleStep from "../reviewed-module-step"
import { AssistantWorkbookPicker } from "../documents/workbooks/assistant-workbook-picker"
import { AssistantCashReview, type CashConfirmation, type PendingReview } from "../assistant-cash-review"
import type { RunnerOption } from "./chat-direct-reads"

const WorkflowProposalReview = dynamic(() => import("../workflows/workflow-proposal-review"), { ssr: false })

export interface ErpAiComposerContextProps {
  baseContext: ReactNode
  open: boolean
  orgId: number
  identity: string | null | undefined
  operatingCompanyId: number | null | undefined
  sessionKey: string | null | undefined
  historyScope: string
  archived: boolean
  unavailable: boolean
  draftValue: string
  authorizationKey: string
  actionScope: AssistantActionScope | null
  mayReview: boolean
  reviewScope: string
  pendingReview: PendingReview | null
  hasPendingTurn: boolean
  onCancelReview: () => void
  onConfirmCashReview: (confirmation: CashConfirmation) => void
  canPropose: boolean
  proposal: { scope: string; text: string } | null
  onPrepareWorkflow: (text: string) => void
  onReviewWorkflow: (href: string) => void
  onCancelProposal: () => void
  reviewedActions: ReturnType<typeof reviewedActionsFor>
  reviewRequest: { scope: string; request: ReviewRequest } | undefined
  onReviewRequestHandled: () => void
  canUseWorkbook: boolean
  discountComparison: { id: string; productIds: readonly string[] } | null | undefined
  onDismissDiscountComparison: (id: string) => void
  runnerDiscovery: Awaited<ReturnType<typeof discoverRunners>> | undefined
  onRefreshRunners: () => void
  selectedAgent: string
  selectedRunner: RunnerOption | undefined
  currentRunnerView: RunnerView | undefined
  onReattachRunner: (receipt: RunnerReceipt) => void
}

export function ErpAiComposerContext({
  baseContext,
  open,
  orgId,
  identity,
  operatingCompanyId,
  sessionKey,
  historyScope,
  archived,
  unavailable,
  draftValue,
  authorizationKey,
  actionScope,
  mayReview,
  reviewScope,
  pendingReview,
  hasPendingTurn,
  onCancelReview,
  onConfirmCashReview,
  canPropose,
  proposal,
  onPrepareWorkflow,
  onReviewWorkflow,
  onCancelProposal,
  reviewedActions,
  reviewRequest,
  onReviewRequestHandled,
  canUseWorkbook,
  discountComparison,
  onDismissDiscountComparison,
  runnerDiscovery,
  onRefreshRunners,
  selectedAgent,
  selectedRunner,
  currentRunnerView,
  onReattachRunner,
}: ErpAiComposerContextProps) {
  return (
    <>
      {baseContext}
      {mayReview && pendingReview?.scope === reviewScope && !hasPendingTurn && (
        <AssistantCashReview
          review={pendingReview}
          onCancel={onCancelReview}
          onConfirm={onConfirmCashReview}
        />
      )}
      {canPropose && proposal?.scope === historyScope ? (
        <WorkflowProposalReview
          key={JSON.stringify([historyScope, proposal.text])}
          text={proposal.text}
          onReview={onReviewWorkflow}
          onCancel={onCancelProposal}
        />
      ) : canPropose && /^\s*\/workflow(?:\s|$)/i.test(draftValue) ? (
        <Button type="button" size="sm" variant="outline" onClick={() => onPrepareWorkflow(draftValue)}>
          /workflow
        </Button>
      ) : null}
      {open && actionScope && reviewedActions.length > 0 && identity && operatingCompanyId && !selectedRunner &&
        !archived && !unavailable && (
        <ReviewedModuleStep
          key={`${historyScope}:${authorizationKey}`}
          actorIdentity={identity}
          organizationId={orgId}
          companyId={operatingCompanyId}
          conversationKey={sessionKey}
          actions={reviewedActions}
          authorizationKey={authorizationKey}
          request={reviewRequest?.scope === historyScope ? reviewRequest.request : undefined}
          onRequestHandled={onReviewRequestHandled}
        />
      )}
      {open && actionScope && canUseWorkbook && identity && operatingCompanyId && !selectedRunner && !archived ? (
        <AssistantWorkbookPicker
          key={historyScope}
          context={{ identity, organizationId: orgId, companyId: operatingCompanyId }}
        />
      ) : null}
      {discountComparison && operatingCompanyId && open ? (
        <AssistantDiscountComparison
          key={discountComparison.id}
          companyId={operatingCompanyId}
          productIds={discountComparison.productIds}
          onDismiss={() => onDismissDiscountComparison(discountComparison.id)}
        />
      ) : null}
      {operatingCompanyId && (runnerDiscovery?.enabled || currentRunnerView || selectedAgent.startsWith("local:")) ? (
        <LocalRunnerControls
          key={historyScope}
          companyId={operatingCompanyId}
          devices={runnerDiscovery?.devices ?? []}
          refresh={onRefreshRunners}
          selectedValue={selectedAgent}
          discoveryEnabled={Boolean(runnerDiscovery?.enabled)}
          view={currentRunnerView}
          reattach={runnerDiscovery?.enabled && !hasPendingTurn && currentRunnerView?.detached
            ? () => onReattachRunner(currentRunnerView.receipt) : undefined}
        />
      ) : null}
    </>
  )
}

export interface ErpAiOverlayContentProps {
  availableHistory: boolean
  referenceOverlay: ReactNode
  openGuide: { scope: string; request: OpenGuideRequest } | null
  historyScope: string
  orgId: number
  organizationId: number | null | undefined
  operatingCompanyId: number | null | undefined
  actorHistoryScope: string | null
  sourcePreview: { scope: string; documentId: string; versionId: string } | null
  onCloseGuide: () => void
  onGuideSaved: (guide: GuideDocument) => Promise<void>
  onAskGuide: (guide: GuideDraft | GuideDocument, question: string, draftOverride?: GuideDraft) => Promise<string>
  onCloseSourcePreview: () => void
}

export function ErpAiOverlayContent({
  availableHistory,
  referenceOverlay,
  openGuide,
  historyScope,
  orgId,
  organizationId,
  operatingCompanyId,
  actorHistoryScope,
  sourcePreview,
  onCloseGuide,
  onGuideSaved,
  onAskGuide,
  onCloseSourcePreview,
}: ErpAiOverlayContentProps) {
  return (
    <>
      {availableHistory ? referenceOverlay : null}
      <AssistantGuideHost
        request={availableHistory ? guideRequestInScope(openGuide, historyScope) : null}
        organizationId={orgId}
        companyId={operatingCompanyId ?? undefined}
        onClose={onCloseGuide}
        onSaved={onGuideSaved}
        onAsk={onAskGuide}
      />
      {sourcePreview?.scope === actorHistoryScope && organizationId ? (
        <DocumentViewerDialog
          organizationId={BigInt(organizationId)}
          documentId={sourcePreview.documentId}
          versionId={sourcePreview.versionId}
          onOpenChange={open => { if (!open) onCloseSourcePreview() }}
        />
      ) : null}
    </>
  )
}
