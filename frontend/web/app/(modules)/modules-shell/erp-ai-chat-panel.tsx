"use client"

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import { useRouter } from "next/navigation"
import dynamic from "next/dynamic"
import { useQuery } from "@tanstack/react-query"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { NavigationEditorContext } from "@lumiere/ui/forms/navigation-guard-context"
import { useAssistantNativeForms } from "@lumiere/ui/components/assistant-native-form-provider"
import type { AssistantAction, AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import { AIChatPanel, type ChatAction, type ChatContext, type ChatMessage, type ChatMessageSourceRef } from "@lumiere/ui"
import type { ChatNativeActionOutcome } from "@lumiere/ui/lib/ai-chat-types"
import type { OpenGuideRequest } from "@lumiere/ui/lib/assistant-guide-types"
import { useErpSession } from "@lumiere/erp-session"
import { useRecordEvidenceContribution } from "@lumiere/query-hooks/hooks/ai-evidence-contributions"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useAiAgents } from "@lumiere/query-hooks/hooks/ai-agents"
import { useErpAiSelectionReporter } from "@lumiere/query-hooks/erp-ai-selection-context"
import { i18n } from "@lumiere/i18n"
import { assistantAccess, canAccessDraft } from "@/lib/assistant-permissions"
import { useAssistantDraftActions } from "@/lib/use-assistant-draft-actions"
import { useModulePageComposition } from "@/lib/module-page-composition"
import { ChatAlphaAnalytics } from "@/lib/chat-alpha-analytics"
import { useAssistantGuideConversation } from "@/lib/assistant-guide-context"
import { guideLibraryHref } from "@/lib/assistant-guides"
import { chatAgentOptions } from "@/lib/chat-agent-options"
import { useAssistantDiscountComparison, useErpAiErrorQuestion, useErpAiRouteContext } from "@/lib/erp-ai-context"
import { assistantThreadTopic, resolveAiWorkspaceScope } from "@/lib/ai-workspace-scope"
import { reviewedActionsFor } from "../../../lib/reviewed-module-actions"
import type { ReviewRequest } from "../../../lib/reviewed-action-intent"
import type { PlannerScope } from "@/lib/chat-planner-scope"
import type { PendingReview } from "../assistant-cash-review"
import { discoverRunners } from "@/lib/local-runner-client"
import { localRunnerOptions } from "@/lib/local-runner-controls"
import { useAssistantChatHistory } from "@/lib/use-assistant-chat-history"
import { useAssistantHistoryReferences } from "@/lib/use-assistant-history-references"
import type { useChatImportTasks } from "@/lib/chat-import-tasks"
import type { DocumentSelectionDraft } from "@/lib/document-selection-actions"
import { canDisplayAssistantAction, dispatchAssistantPresentation } from "@/lib/assistant-presentation-dispatcher"
import {
  historyModuleLabel,
  mapStoredHistoryMessages,
  type SelectionImportHandler,
} from "./chat-helpers"
import { useErpAiChatTurn } from "./use-erp-ai-chat-turn"
import { useErpAiChatHistoryProps } from "./chat-history-controls"
import { ErpAiComposerContext, ErpAiOverlayContent } from "./erp-ai-chat-slots"

const SalesContinuation = dynamic(() => import("../sales-continuation"), { ssr: false })

export type ErpAiChatPanelProps = Omit<ComponentProps<typeof AIChatPanel>, "onSendMessage" | "context"> & {
  planner?: PlannerScope
  firstOrgProfile: boolean
  farmOperationsEnabled: boolean
  onRevealWorkspace: () => void
  onRevealChat: () => void
  selectionDraft: DocumentSelectionDraft | null
  registerSelectionImport: (handler?: SelectionImportHandler) => () => void
  useImportTasks: typeof useChatImportTasks
}

export function ErpAiChatPanel({
  planner,
  firstOrgProfile,
  farmOperationsEnabled,
  onRevealWorkspace,
  onRevealChat,
  selectionDraft,
  registerSelectionImport,
  useImportTasks,
  ...props
}: ErpAiChatPanelProps) {
  const { organizationId, identity, activeCompanyReady } = useErpSession()
  const { route, module, activeTab, selection } = useErpAiRouteContext()
  const selectionReporter = useErpAiSelectionReporter()
  const orgId = organizationId ?? 0
  const orgReady = organizationId != null && organizationId > 0
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const { request: discountComparison, clear: clearDiscountComparison } = useAssistantDiscountComparison()
  const router = useRouter()
  const workspaceProfile = useWorkspaceProfile()
  const rbac = useRBAC()
  const navigationGuard = useContext(NavigationEditorContext)
  const nativeForms = useAssistantNativeForms()
  const pageComposition = useModulePageComposition()
  const actionScope = useMemo<AssistantActionScope | null>(() => identity && orgReady && activeCompanyReady && operatingCompanyId
    ? { actorId: identity, organizationId: String(organizationId), companyId: String(operatingCompanyId) } : null,
  [identity, orgReady, organizationId, activeCompanyReady, operatingCompanyId])
  const agentsQuery = useAiAgents(orgId, orgReady && operatingCompanyId != null)
  const chatAgents = useMemo(
    () => chatAgentOptions(agentsQuery.data ?? [], operatingCompanyId),
    [agentsQuery.data, operatingCompanyId],
  )
  const [selectedAgent, setSelectedAgent] = useState("default")
  useEffect(() => setSelectedAgent("default"), [organizationId, operatingCompanyId])
  const requestedAgentId = chatAgents.some(({ value }) => value === selectedAgent) ? Number(selectedAgent) : undefined

  const readScope = { actor: identity, organizationId: orgId, companyId: operatingCompanyId }
  const history = useAssistantChatHistory(readScope, props.open, onRevealChat)
  const actorHistoryScope = history.scope
  const sessionKey = history.sessionKey
  const historyScope = JSON.stringify([identity, organizationId, operatingCompanyId, sessionKey])
  const runnerReceiptKey = `lumiere:local-runner:v1:${historyScope}`
  const runnerQuery = useQuery({
    queryKey: ["assistant-local-runner", actorHistoryScope],
    enabled: Boolean(props.open && actorHistoryScope && operatingCompanyId && operatingCompanyId > 0),
    queryFn: ({ signal }) => discoverRunners(operatingCompanyId!, signal),
    retry: false,
    refetchInterval: query => query.state.data?.enabled ? 4_000 : false,
  })
  const runnerDiscovery = runnerQuery.isError ? undefined : runnerQuery.data
  const runnerAgents = useMemo(() => runnerDiscovery?.enabled ? localRunnerOptions(runnerDiscovery.devices) : [], [runnerDiscovery])
  const selectedRunner = runnerAgents.find(option => option.value === selectedAgent)
  const availableHistory = !history.unavailable && (!history.session.isError || Boolean(history.session.data))

  const currentHistoryScope = useRef(historyScope)
  currentHistoryScope.current = historyScope
  const historyMessageIds = useMemo(() => history.messageRows.map(row => String(row.id)), [history.messageRows])
  const {
    historyRefs, renderMessageActions, composerContext, referenceOverlay, clearReferences, renderCitation, renderImportDecision,
  } = useAssistantHistoryReferences({
    scopeKey: actorHistoryScope,
    sessionKey,
    companyId: operatingCompanyId,
    onNewChat: history.newChat,
    onOpenMessage: history.openMessage,
    messageIds: historyMessageIds,
    readonly: history.archived || !availableHistory,
  })

  const [selectedScope, setSelectedScope] = useState("current")
  useEffect(() => {
    if (selection?.explicit) setSelectedScope("current")
  }, [selection])
  const [openGuide, setOpenGuide] = useState<{ scope: string; request: OpenGuideRequest } | null>(null)
  const guideConversation = useAssistantGuideConversation()
  const errorQuestion = useErpAiErrorQuestion()
  const appliedComposerRequests = useRef({ scope: actorHistoryScope, ids: new Set<string>() })
  if (appliedComposerRequests.current.scope !== actorHistoryScope) {
    appliedComposerRequests.current = { scope: actorHistoryScope, ids: new Set() }
  }
  const markComposerRequestApplied = useCallback((id: string) => {
    const { ids } = appliedComposerRequests.current
    ids.add(id)
    if (ids.size > 8) {
      const first = ids.values().next().value
      if (first) ids.delete(first)
    }
  }, [])
  const revealWorkspace = useRef(onRevealWorkspace)
  revealWorkspace.current = onRevealWorkspace
  const activeScope = useRef<string | null>(null)
  activeScope.current = actorHistoryScope

  const access = useMemo(() => assistantAccess(rbac, actionScope, {
    workspaceProfile, farmOperationsEnabled, firstOrgProfile,
  }), [rbac, actionScope, workspaceProfile, farmOperationsEnabled, firstOrgProfile])
  const { contextOptions, allowedModules: allowedActionModules, canOpenSkillSetup } = access
  const reviewedActions = useMemo(() => reviewedActionsFor(access), [access])
  const [proposal, setProposal] = useState<{ scope: string; text: string } | null>(null)
  const canPropose = access.canPrepareWorkflow && props.open && !history.archived && !history.unavailable
    && !(module === "workflows" && activeTab === "builder")
  const canProposeRef = useRef(canPropose)
  canProposeRef.current = canPropose
  const prepareWorkflow = (text: string) => setProposal({ scope: historyScope, text })
  const reviewWorkflow = (href: string) => {
    const open = () => {
      if (!canProposeRef.current || currentHistoryScope.current !== historyScope) return
      setProposal(null)
      revealWorkspace.current()
      router.push(href)
    }
    if (navigationGuard) navigationGuard.proceed(open, () => undefined)
    else open()
  }

  const actionContext = useMemo(() => ({
    ...access, actionScope, scopeKey: actorHistoryScope, reviewedActions,
  }), [access, actionScope, actorHistoryScope, reviewedActions])
  const currentActionContext = useRef({ ...actionContext, pageComposition })
  currentActionContext.current = { ...actionContext, pageComposition }
  const activeScopeOption = contextOptions.some(option => option.value === selectedScope) ? selectedScope : "current"
  const workspaceScope = useMemo(
    () => resolveAiWorkspaceScope(activeScopeOption, route, selection, contextOptions),
    [activeScopeOption, contextOptions, route, selection],
  )

  const draftActions = useAssistantDraftActions(orgId, operatingCompanyId, actorHistoryScope, access.drafts)
  const citeSource = useRecordEvidenceContribution(orgId)
  const companiesQuery = useCompanies(orgId, orgReady)
  const importTasks = useImportTasks({
    identity,
    organizationId: orgId,
    companyId: operatingCompanyId,
    conversationKey: sessionKey,
    renderHistoryDecision: renderImportDecision,
    readonly: history.archived || !availableHistory,
  })
  useEffect(() => registerSelectionImport(importTasks.onImportFiles), [importTasks.onImportFiles, registerSelectionImport])
  const [sourcePreview, setSourcePreview] = useState<{ scope: string; documentId: string; versionId: string } | null>(null)
  const scopedSelectionDraft = selectionDraft?.scope === actorHistoryScope ? selectionDraft : null
  const plannerEnabled = planner?.organizationId === orgId && !!operatingCompanyId && planner.companyIds.includes(operatingCompanyId)
  const reviewScope = JSON.stringify([historyScope, access.authorizationKey, selectedAgent])
  const mayReview = plannerEnabled && allowedActionModules.includes("accounting") && access.allows("ai_agent_run", "write") &&
    !selectedRunner && !historyRefs?.length && !workspaceScope.selection && !importTasks.focusedTask &&
    !history.archived && availableHistory && props.open && (selectedAgent === "default" || !!requestedAgentId)
  const activeReviewScope = useRef<string | null>(null)
  activeReviewScope.current = mayReview ? reviewScope : null
  const [pendingReview, setPendingReview] = useState<PendingReview | null>(null)
  useEffect(() => { setPendingReview(null) }, [reviewScope, mayReview])
  const [reviewRequest, setReviewRequest] = useState<{ scope: string; request: ReviewRequest }>()

  const importCompany = companiesQuery.data?.find(company => String(company.id) === String(operatingCompanyId))
  const composerRequest = errorQuestion ?? scopedSelectionDraft
  const pendingComposerRequest = composerRequest && sessionKey && !appliedComposerRequests.current.ids.has(composerRequest.id)
    ? composerRequest
    : null

  const chatContext = useMemo(
    (): ChatContext => ({
      activeView: workspaceScope.usesCurrentPage ? (module ? historyModuleLabel(module) : workspaceScope.label) : workspaceScope.label,
      ...assistantThreadTopic(workspaceScope, module, activeTab),
      companyId: operatingCompanyId ?? undefined,
      selectedData: workspaceScope.selection ?? undefined,
    }),
    [activeTab, operatingCompanyId, module, workspaceScope],
  )

  const initialMessages = useMemo((): ChatMessage[] => {
    if (!sessionKey || !actorHistoryScope || !availableHistory) return []
    return mapStoredHistoryMessages({
      messageRows: history.messageRows,
      orgId,
      operatingCompanyId,
      actionScope,
      actionContext,
    })
  }, [availableHistory, history.messageRows, sessionKey, actorHistoryScope, orgId, operatingCompanyId, actionScope, actionContext])

  const lowStockUnavailable = !access.canScanStock
    ? i18n.t("aiChat.deck.stockAccess")
    : selectedAgent.startsWith("local:") || historyRefs?.length || importTasks.focusedTask || workspaceScope.selection
      ? i18n.t("aiChat.deck.stockContext")
      : undefined

  const turn = useErpAiChatTurn({
    open: props.open,
    orgId,
    orgReady,
    identity,
    operatingCompanyId,
    companiesLoading: companiesQuery.isLoading,
    module,
    activeTab,
    sessionKey,
    actorHistoryScope,
    historyScope,
    availableHistory,
    history,
    chatContext,
    initialMessages,
    access,
    actionScope,
    allowedActionModules,
    currentActionContext,
    workspaceScope,
    pageComposition,
    selectedAgent,
    requestedAgentId,
    runnerReceiptKey,
    runnerEnabled: Boolean(runnerDiscovery?.enabled),
    selectedRunner,
    historyRefs,
    clearReferences,
    focusedImportTask: importTasks.focusedTask,
    scopedSelectionDraft,
    farmOperationsEnabled,
    plannerEnabled,
    reviewScope,
    mayReview,
    pendingReview,
    setPendingReview,
    activeReviewScope,
    lowStockUnavailable,
    setReviewRequest,
    currentHistoryScope,
    activeScope,
  })

  useEffect(() => guideConversation.register(turn.askAboutGuide), [guideConversation.register, turn.askAboutGuide])

  const chatConfig = useMemo(
    () => ({
      ...props.config,
      enableFileUpload: true,
      actionDraftScopeKey: actorHistoryScope ?? undefined,
      canDisplayAction: (action: ChatAction) => action.type === "draft"
        ? Boolean(action.draft && canAccessDraft(access.drafts, operatingCompanyId, action.draft, "read"))
        : canDisplayAssistantAction(actionContext, action.nativeAction),
      renderSalesContinuation: (draft: { draftId: number; companyId?: number }) =>
        access.canContinueSales && actorHistoryScope && draft.companyId === operatingCompanyId && operatingCompanyId
          ? <SalesContinuation key={`${actorHistoryScope}:${draft.draftId}:${access.authorizationKey}`} permitted={access.allows} organizationId={orgId} companyId={operatingCompanyId} draftId={draft.draftId} />
          : null,
      guideLibraryHref: operatingCompanyId ? guideLibraryHref(String(operatingCompanyId), module ?? undefined) : undefined,
      onOpenGuide: (request: OpenGuideRequest) => {
        if (actorHistoryScope) setOpenGuide({ scope: historyScope, request })
      },
      onClearFollowUpAnchors: () => { turn.clearFollowUpAnchors.current = sessionKey ?? null },
      onApproveActionDraft: draftActions.onApprove,
      onRejectActionDraft: draftActions.onReject,
      onUpdateActionDraft: draftActions.onUpdateDraft,
      onRefreshActionDraft: draftActions.onRefresh,
      onNativeAction: (proposed: AssistantAction, messageId: string): Promise<ChatNativeActionOutcome> =>
        dispatchAssistantPresentation(proposed, {
          current: () => currentActionContext.current,
          nativeForms,
          navigationGuard,
          pageComposition: () => currentActionContext.current.pageComposition,
          push: router.push,
          reveal: () => revealWorkspace.current(),
        }, {
          isCurrent: () => currentHistoryScope.current === historyScope,
          origin: sessionKey && /^[1-9][0-9]{0,19}$/.test(messageId) ? { sessionKey, messageId } : undefined,
        }),
      onOpenDocumentSource: (source: ChatMessageSourceRef) => {
        if (!actorHistoryScope || source.source_kind !== "managed_document_selection" ||
          !source.entity_id || !source.source_version ||
          !/^[1-9]\d*$/.test(source.entity_id) || !/^[1-9]\d*$/.test(source.source_version)) return
        setSourcePreview({ scope: actorHistoryScope, documentId: source.entity_id, versionId: source.source_version })
      },
      onCiteSource: async ({ messageId, source }: { messageId: string; source: ChatMessageSourceRef }) => {
        if (!sessionKey || operatingCompanyId == null || operatingCompanyId <= 0 || source.passage_id == null) {
          throw new Error("Chat session or passage reference is not ready")
        }
        await citeSource.mutateAsync({
          companyId: operatingCompanyId,
          sessionRef: sessionKey,
          turnRef: messageId,
          eventRef: `cite:${messageId}:${source.passage_id}`,
          introducedKind: "source_version",
          passageId: source.passage_id,
          inspectionState: "user_reported",
        })
      },
    }),
    [
      access, actionContext, draftActions, actorHistoryScope, historyScope, citeSource,
      operatingCompanyId, props.config, sessionKey, module, orgId, nativeForms,
      navigationGuard, router, turn.clearFollowUpAnchors,
    ],
  )

  const historyProps = useErpAiChatHistoryProps({
    readScope,
    actorHistoryScope,
    historyScope,
    sessionKey,
    operatingCompanyId,
    availableHistory,
    history,
    allowedActionModules,
    inFlight: turn.inFlight,
    currentHistoryScope,
  })

  return (
    <AIChatPanel
      key={JSON.stringify([identity, organizationId, operatingCompanyId])}
      {...props}
      {...(canPropose ? { onPrepareWorkflow: prepareWorkflow } : {})}
      config={chatConfig}
      context={chatContext}
      initialMessages={initialMessages}
      conversationKey={historyScope}
      draft={history.draft}
      allowOutputRequests={!scopedSelectionDraft || !history.draft.value.includes(scopedSelectionDraft.text)}
      sendPending={Boolean(turn.pendingTurn)}
      turnProjection={turn.pendingTurn?.projection ?? turn.recentTurns.current.get(historyScope)}
      turnProgress={turn.pendingTurn?.progress}
      canOpenSkillSetup={canOpenSkillSetup}
      onStopReply={turn.pendingTurn?.canStop ? turn.stopReply : undefined}
      renderMessageActions={renderMessageActions}
      renderImportTask={importTasks.renderReceipt}
      renderCitation={renderCitation}
      composerContext={
        <ErpAiComposerContext
          baseContext={composerContext}
          open={props.open}
          orgId={orgId}
          identity={identity}
          operatingCompanyId={operatingCompanyId}
          sessionKey={sessionKey}
          historyScope={historyScope}
          archived={history.archived}
          unavailable={history.unavailable}
          draftValue={history.draft.value}
          authorizationKey={access.authorizationKey}
          actionScope={actionScope}
          mayReview={mayReview}
          reviewScope={reviewScope}
          pendingReview={pendingReview}
          hasPendingTurn={Boolean(turn.pendingTurn)}
          onCancelReview={() => setPendingReview(null)}
          onConfirmCashReview={confirmation => {
            void turn.sendTurn(confirmation, undefined, crypto.randomUUID()).catch(() => {
              // In-flight turn errors are shown in the same conversation projection.
            })
          }}
          canPropose={canPropose}
          proposal={proposal}
          onPrepareWorkflow={prepareWorkflow}
          onReviewWorkflow={reviewWorkflow}
          onCancelProposal={() => setProposal(null)}
          reviewedActions={reviewedActions}
          reviewRequest={reviewRequest}
          onReviewRequestHandled={() => setReviewRequest(undefined)}
          canUseWorkbook={access.canUseWorkbook}
          discountComparison={discountComparison}
          onDismissDiscountComparison={id => clearDiscountComparison?.(id)}
          runnerDiscovery={runnerDiscovery}
          onRefreshRunners={() => { void runnerQuery.refetch() }}
          selectedRunner={selectedRunner}
          currentRunnerView={turn.currentRunnerView}
          onReattachRunner={turn.reattachRunner}
        />
      }
      history={historyProps}
      composerRequest={pendingComposerRequest}
      onComposerRequestApplied={markComposerRequestApplied}
      modal={Boolean(errorQuestion)}
      historySaveFailed={turn.failedHistoryScope === historyScope}
      overlayContent={
        <ErpAiOverlayContent
          availableHistory={availableHistory}
          referenceOverlay={referenceOverlay}
          openGuide={openGuide}
          historyScope={historyScope}
          orgId={orgId}
          organizationId={organizationId}
          operatingCompanyId={operatingCompanyId}
          actorHistoryScope={actorHistoryScope}
          sourcePreview={sourcePreview}
          onCloseGuide={() => setOpenGuide(null)}
          onGuideSaved={turn.onGuideSaved}
          onAskGuide={turn.askAboutGuide}
          onCloseSourcePreview={() => setSourcePreview(null)}
        />
      }
      contextOptions={contextOptions}
      selectedContext={activeScopeOption}
      onClearSelection={workspaceScope.selection ? selectionReporter?.clearSelection : undefined}
      onContextChange={setSelectedScope}
      agentOptions={runnerAgents.length ? [...chatAgents, ...runnerAgents] : chatAgents}
      selectedAgent={selectedAgent}
      onAgentChange={setSelectedAgent}
      lowStock={{ unavailableReason: lowStockUnavailable, run: (skillTurn, turnId) => turn.sendTurn(skillTurn, undefined, turnId) }}
      onSendMessage={turn.onSendMessage}
      onStreamMessage={turn.onStreamMessage}
      enableChatAttachments
      onImportFiles={importTasks.onImportFiles}
      onOpenSavedImports={importTasks.openSavedImports}
      importFileNames={importTasks.fileNames}
      importFocusedFileNames={importTasks.focusedFileNames}
      onClearImportFocus={importTasks.clearFocus}
      showWorkbench={access.canUseWorkbench}
      importTaskContent={<>
        {orgReady && identity && operatingCompanyId ? (
          <ChatAlphaAnalytics key={JSON.stringify([identity, orgId, operatingCompanyId, sessionKey])}
            companyId={operatingCompanyId} companyName={importCompany?.name} />
        ) : null}
        {importTasks.content}
      </>}
      importCompanyLabel={importCompany?.name ?? (operatingCompanyId ? `Company ${operatingCompanyId}` : undefined)}
      importScopeKey={JSON.stringify([identity, organizationId, operatingCompanyId, sessionKey])}
    />
  )
}
