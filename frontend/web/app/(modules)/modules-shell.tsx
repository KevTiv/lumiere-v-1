"use client"

import { WorkspaceProfileProvider, useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible } from "@lumiere/ui/lib/workspace-profile"
import { assistantAccess, canAccessDraft } from "@/lib/assistant-permissions"
import { useAssistantDraftActions } from "@/lib/use-assistant-draft-actions"
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import dynamic from "next/dynamic"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@lumiere/ui/components/button"
import { toast } from "sonner"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { WorkspaceCalendarChecks } from "./calendar/workspace-calendar-checks"
import { SpecialistTools } from "../../components/specialist-tools"
import { RealtimeStatus } from "../../components/realtime-status"
import { NavigationEditorContext } from "@lumiere/ui/forms/navigation-guard-context"
import { AssistantNativeFormProvider, useAssistantNativeFormController, useAssistantNativeForms } from "@lumiere/ui/components/assistant-native-form-provider"
import { ASSISTANT_PAGE_MODULES, resolveAssistantActionRequest, type AssistantAction, type AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import { ModulePageCompositionProvider, useModulePageComposition } from "@/lib/module-page-composition"
import {
  DashboardSidebar,
  DashboardWorkspace,
  ErpCommandPalette,
  AIChatPanel,
  ChatHistoryPanel,
  NotebookPanel,
  JournalPanel,
  ChatterUploaderProvider,
  NotificationBell,
  recentNotifications,
} from "@lumiere/ui"
import { ChatAlphaAnalytics } from "@/lib/chat-alpha-analytics"
import { useWebChatterUploader } from "@/lib/chatter-attachment-uploader"
import { outputQuery, readOutputRequest, type ChatOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import { AssistantGuideHost } from "../../components/assistant-guide-host"
import { AssistantGuideConversationProvider, useAssistantGuideConversation } from "@/lib/assistant-guide-context"
import { guideDraftQuestion, guideQuestionEdits, guideQuestionContext, guideRequestInScope, guideLibraryHref, guideReferencesMetadata, parseStoredGuideReferences, readAssistantGuide, withGuideReferencesMetadata } from "@/lib/assistant-guides"
import { isSavedGuide, type GuideDocument, type GuideDraft, type GuideReference, type OpenGuideRequest } from "@lumiere/ui/lib/assistant-guide-types"
import { EntityCurrencyBoundary } from "@/lib/entity-currency-boundary"
import { useErpSession } from "@lumiere/erp-session"
import type { ChatContext, ChatMessage, ChatMessageSourceRef, ChatAction } from "@lumiere/ui"
import type { ChatNativeActionOutcome, ChatSkillTurn } from "@lumiere/ui/lib/ai-chat-types"
import {
  atCommandsToIncludeTypes,
  buildAiUiContext,
  parseAtCommands,
  resolveAiSourceHref,
} from "@lumiere/query-hooks/ai-ui-context"
import {
  chatActionsToMetadata,
  requestedOrderReducer,
  parseStoredChatActions,
  parseStoredChatRunId,
  persistedDraftsToChatActions,
} from "@lumiere/query-hooks/action-draft-intent"
import {
  useUpdateAiChatSession,
  type AiChatHistoryReference,
  useAppendAiChatMessage,
  useCreateAiChatSession,
  useAiMemoryRag,
  type AiRagSource,
} from "@lumiere/query-hooks/hooks/ai-memory"
import {
  useAiActionDraft,
} from "@lumiere/query-hooks/hooks/ai-harness"
import {
  usePersistGatewayActionDrafts,
  fetchAiActionDraftPayload,
} from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { useApprovalInboxCount } from "@lumiere/query-hooks/hooks/approvals"
import { useRecordEvidenceContribution } from "@lumiere/query-hooks/hooks/ai-evidence-contributions"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useAiAgents } from "@lumiere/query-hooks/hooks/ai-agents"
import { chatAgentOptions } from "@/lib/chat-agent-options"
import { ErpAiRouteContextProvider, ErpAiChatControllerProvider, useErpAiRouteContext, useErpAiErrorQuestion, useAssistantDiscountComparison } from "@/lib/erp-ai-context"
import { AssistantDiscountComparison } from "../../components/assistant-discount-comparison"
import { isAssistantErrorQuestion } from "@/lib/assistant-error-help"
import { AI_WORKSPACE_SCOPES, assistantThreadTopic, resolveAiWorkspaceScope } from "@/lib/ai-workspace-scope"
import { useFarmOperationsEnabled } from "@/lib/use-farm-operations-enabled"
import { parseFarmComparisonRequest, readAssistantFarmMetrics } from "@/lib/assistant-farm-metrics"
import { reviewedActionsFor } from "../../lib/reviewed-module-actions"
import { reviewIntent, type ReviewRequest } from "../../lib/reviewed-action-intent"
import ReviewedModuleStep from "./reviewed-module-step"
import { AssistantWorkbookPicker } from "./documents/workbooks/assistant-workbook-picker"
import { orderTurn } from "@/lib/order-turn"
import { prepareAssistantWorkbook, requestedWorkbookReview } from "@/lib/assistant-workbook-review"
import { useAiFinanceReview } from "@lumiere/query-hooks/hooks/ai-skills"
import { directRead } from "@/lib/assistant-read-plan"
import type { PlannerScope } from "@/lib/chat-planner-scope"
import { AssistantCashReview, confirmCashReview, planChatRead, type CashConfirmation, type PendingReview } from "./assistant-cash-review"
import { parseAssistantDomainRead, readAssistantDomainRead } from "@/lib/assistant-domain-reads"
import { scanLowStock } from "@lumiere/query-hooks/hooks/ai-low-stock"
import { lowStockReply } from "@/lib/assistant-low-stock"
import { parseAssistantSupportRecord, readAssistantSupportRecord } from "@/lib/assistant-support-records"
import { useErpAiSelectionReporter } from "@lumiere/query-hooks/erp-ai-selection-context"
import { performSignOut } from "@/lib/auth-sign-out"
import { revokeOfflineReaders } from "@/lib/offline-lifecycle"
import {
  turnFailure, assistantAnswer, assistantHistoryResult, assistantOutputWithheld, assistantRagPath, assistantSetupFailure, coordinateAssistantTurn,
  parseStoredAssistantRecovery, parseStoredContextRecovery, readAssistantReply, withAssistantRecoveryMetadata, type AssistantTurnFailure,
} from "@/lib/assistant-turn"
import { i18n } from "@lumiere/i18n"
import { discoverRunners, followRunnerTurn, startRunnerTurn } from "@/lib/local-runner-client"
import { localRunnerOptions, LocalRunnerControls, type RunnerView } from "@/lib/local-runner-controls"
import { initialRunnerActivity, readRunnerReceipt, type RunnerReceipt } from "@/lib/local-runner-state"
import { readChatAttachments, readStoredChatAttachmentNames } from "@/lib/ai-chat-attachments"
import { MAX_ASSISTANT_PINS, assistantHistoryScope, assistantSessionDate, saveAssistantHistory } from "@/lib/assistant-history"
import { assistantHistoryLink, useAssistantChatHistory } from "@/lib/use-assistant-chat-history"
import { useAssistantHistoryReferences } from "@/lib/use-assistant-history-references"
import { useChatImportTasks } from "@/lib/chat-import-tasks"
import { asksToContinueSavedImport } from "@/lib/chat-import-task"
import {
  DocumentSelectionActionsContext, documentSelectionAnalysisReference,
  documentSelectionMatchesScope, documentSelectionPreparation,
  documentSelectionQuestion, readDocumentSelectionFile,
  type DocumentSelectionAction, type DocumentSelection, type DocumentSelectionDraft,
} from "@/lib/document-selection-actions"
import { DocumentViewerDialog } from "../../components/document-viewer-dialog"
import type { ImportPreparation } from "@/lib/import-preparation"

type SelectionImportHandler = (files: File[], preparation: ImportPreparation) => Promise<void>

import { recordPageHref } from "@/lib/record-page-href"
import { renderWorkflowResults } from "../../components/command-palette-workflow-results"
import { useWorkflowSearchEvents } from "../../hooks/use-workflow-search-events"
import { parseStoredImportTaskIds, scopedImportTaskStatuses } from "@/lib/import-task-status"
import { canDisplayAssistantAction, dispatchAssistantPresentation } from "@/lib/assistant-presentation-dispatcher"
import { assistantPresentationReply, modelNativeChatActions, parseNativeChatActions, withNativeActionsMetadata } from "@/lib/assistant-native-actions"
import { useCurrentUserProfile } from "@lumiere/query-hooks/hooks/auth"
import {
  useMailMessages,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
} from "@lumiere/query-hooks/hooks/messages"

function mapRagSourceToChatSource(s: AiRagSource): ChatMessageSourceRef {
  return {
    kind: s.kind,
    trust: s.trust,
    entity_type: s.entity_type,
    entity_id: s.entity_id,
    ...(s.from_anchor === true ? { from_anchor: true } : {}),
    source_kind: s.source_kind,
    source_key: s.source_key,
    source_version: s.source_version,
    passage_id: s.passage_id,
    passage_key: s.passage_key,
    content_hash: s.content_hash,
    instruction_trust: "untrusted",
    label: s.label,
    field: s.field,
    score: s.score,
    excerpt: s.text_snippet.length > 220 ? `${s.text_snippet.slice(0, 220)}…` : s.text_snippet,
    snapshot_at: s.snapshot_at,
    url: s.url,
    fetched_at: s.fetched_at,
    href: s.url ?? resolveAiSourceHref({
      entity_type: s.entity_type,
      entity_id: s.entity_id,
      source_kind: s.source_kind,
      source_key: s.source_key,
    }),
  }
}

function parseStoredSources(raw?: string | null): ChatMessageSourceRef[] | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as ChatMessageSourceRef[]
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function dateFromStored(raw: unknown): Date {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return new Date(raw > 10_000_000_000 ? raw / 1000 : raw)
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const numeric = Number(raw)
    if (Number.isFinite(numeric)) return dateFromStored(numeric)
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

function historyModuleLabel(module: string) {
  const label = AI_WORKSPACE_SCOPES.find(option => option.pathname === `/${module}`)?.label
  return label ?? (module === "ai-assistant" ? "AI Assistant" : module.charAt(0).toUpperCase() + module.slice(1))
}

type TurnProgress = ComponentProps<typeof AIChatPanel>["turnProgress"]
type TurnProjection = NonNullable<ComponentProps<typeof AIChatPanel>["turnProjection"]>
type InFlightTurn = {
  controller: AbortController
  progress?: TurnProgress
  canStop?: boolean
  stopped?: boolean
  projection?: Extract<TurnProjection, { settled: false }>
  frame?: number
}
const MAX_RECENT_CHAT_TURNS = 4

function storedRunnerReceipt(key: string) {
  try { return readRunnerReceipt(window.sessionStorage, key) }
  catch { return undefined }
}

const SalesContinuation = dynamic(() => import("./sales-continuation"), { ssr: false })

function readStoredTurnId(raw?: string | null): string | undefined {
  if (!raw) return undefined
  try {
    const turnId = JSON.parse(raw)?.turnId
    return typeof turnId === "string" ? turnId : undefined
  } catch {
    return undefined
  }
}

function withStoredTurnMetadata(turnId: string, earlierContextUnavailable: boolean | undefined, raw: string | null, importTaskIds?: string[], retryOfTurnId?: string, outputRequest?: ChatOutputRequest) {
  return JSON.stringify({
    ...(raw ? JSON.parse(raw) : {}),
    turnId,
    ...(earlierContextUnavailable && { earlierContextUnavailable }),
    ...(importTaskIds?.length && { importTaskIds }),
    ...(retryOfTurnId && { retryOfTurnId }),
    ...(outputRequest && { outputRequest }),
  })
}

const WorkflowProposalReview = dynamic(() => import("./workflows/workflow-proposal-review"), { ssr: false })

function ErpAiChatPanel({
  planner,
  firstOrgProfile,
  farmOperationsEnabled,
  onRevealWorkspace,
  onRevealChat,
  selectionDraft,
  registerSelectionImport,
  ...props
}: Omit<ComponentProps<typeof AIChatPanel>, "onSendMessage" | "context"> & {
  planner?: PlannerScope
  firstOrgProfile: boolean
  farmOperationsEnabled: boolean
  onRevealWorkspace: () => void
  onRevealChat: () => void
  selectionDraft: DocumentSelectionDraft | null
  registerSelectionImport: (handler?: SelectionImportHandler) => () => void
}) {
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
  const requestedAgentId = chatAgents.some(({ value }) => value === selectedAgent)
    ? Number(selectedAgent)
    : undefined
  const rag = useAiMemoryRag()
  const actionDraft = useAiActionDraft()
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
  const [runnerView, setRunnerView] = useState<{ scope: string; view: RunnerView }>()
  const [reattachedAttempt, setReattachedAttempt] = useState<string>()
  const currentRunnerView = runnerView?.scope === historyScope ? runnerView.view : undefined
  const availableHistory = !history.unavailable && (!history.session.isError || Boolean(history.session.data))
  const [failedHistoryScope, setFailedHistoryScope] = useState<string | null>(null)
  const [, refreshSending] = useState(0)
  const inFlight = useRef(new Map<string, InFlightTurn>())
  const recentTurns = useRef(new Map<string, TurnProjection>())
  // Set when the user dismisses "Using: ..."; held until an answer with sources lands.
  const clearFollowUpAnchors = useRef<string | null>(null)
  const currentHistoryScope = useRef(historyScope)
  currentHistoryScope.current = historyScope
  const currentActorHistory = useRef({ scope: actorHistoryScope })
  if (currentActorHistory.current.scope !== actorHistoryScope) currentActorHistory.current = { scope: actorHistoryScope }
  useEffect(() => {
    const requests = inFlight.current
    const recent = recentTurns.current
    return () => {
      for (const { controller, frame } of requests.values()) {
        controller.abort()
        if (frame !== undefined) cancelAnimationFrame(frame)
      }
      requests.clear()
      recent.clear()
    }
  }, [actorHistoryScope])
  const updateChatSession = useUpdateAiChatSession(readScope)
  const [rename, setRename] = useState<{ scope: string; title: string } | null>(null)
  const [historyCommandError, setHistoryCommandError] = useState<{ scope: string; message: string } | null>(null)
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

  const persistActionDrafts = usePersistGatewayActionDrafts(orgId, operatingCompanyId ?? 0)
  const draftActions = useAssistantDraftActions(orgId, operatingCompanyId, actorHistoryScope, access.drafts)
  const createSession = useCreateAiChatSession(orgId, operatingCompanyId)
  const appendMessage = useAppendAiChatMessage(orgId, operatingCompanyId)
  const citeSource = useRecordEvidenceContribution(orgId)
  const companiesQuery = useCompanies(orgId, orgReady)
  const importTasks = useChatImportTasks({ identity, organizationId: orgId, companyId: operatingCompanyId, conversationKey: sessionKey, renderHistoryDecision: renderImportDecision, readonly: history.archived || !availableHistory })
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
  const { mutateAsync: reviewCash } = useAiFinanceReview("finance_report_review")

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
    return history.messageRows
      .filter((row) => String(row.organizationId ?? row.organization_id) === String(orgId)
        && String(row.companyId ?? row.company_id) === String(operatingCompanyId))
      .map((row): ChatMessage => {
        const sources = parseStoredSources(row.sourcesJson ?? row.sources_json)
        return {
          id: String(row.id),
          role:
            row.role === "user" || row.role === "assistant" || row.role === "system"
              ? row.role
              : "assistant",
          content: row.content,
          attachmentNames: readStoredChatAttachmentNames(row.metadata),
          timestamp: dateFromStored(row.createDate ?? row.create_date),
          sources,
          actions: [
            ...(parseStoredChatActions(row.metadata) ?? []),
            ...parseNativeChatActions(row.metadata, actionScope).filter(card => canDisplayAssistantAction(actionContext, card.nativeAction)),
          ] as ChatAction[],
          guides: parseStoredGuideReferences(row.metadata),
          importTaskIds: row.role === "assistant" ? parseStoredImportTaskIds(row.metadata, sources) : undefined,
          recoveryPath: parseStoredAssistantRecovery(row.metadata),
          contextRecovery: row.role === "assistant" ? parseStoredContextRecovery(row.metadata) : undefined,
          metadata: {
            model: row.model ?? undefined,
            duration:
              row.durationMs != null
                ? Number(row.durationMs)
                : row.duration_ms != null
                  ? Number(row.duration_ms)
                  : undefined,
            runId: parseStoredChatRunId(row.metadata),
            companyId: operatingCompanyId ?? undefined,
            turnId: row.turnId || readStoredTurnId(row.metadata),
            historyTruncated: row.historyTruncated === true,
            outputRequest: readOutputRequest(row.metadata),
            outputUnavailable: row.status != null && row.status !== "completed",
          },
        }
      })
  }, [availableHistory, history.messageRows, sessionKey, actorHistoryScope, orgId, operatingCompanyId, actionScope, actionContext])

  useEffect(() => {
    const recent = recentTurns.current.get(historyScope)
    if (recent && initialMessages.some(message => message.role === "assistant" && message.metadata?.turnId === recent.id)) {
      recentTurns.current.delete(historyScope)
      refreshSending(version => version + 1)
    }
  }, [historyScope, initialMessages])

  const ensureSession = useCallback(async (question?: string) => {
    if (!sessionKey || !orgReady || operatingCompanyId == null || operatingCompanyId <= 0) throw new Error("Conversation context is unavailable")
    if (history.archived || !availableHistory) throw new Error("Restore or reopen this conversation before sending.")
    if (history.session.data) return
    await createSession.mutateAsync({
        session_key: sessionKey,
        title: question?.trim().replace(/\s+/g, " ").slice(0, 80) || "Lumière Assistant",
        route: chatContext.route,
        module: chatContext.module ?? "ai-assistant",
        active_tab: chatContext.activeTab ?? null,
    })
  }, [chatContext, createSession, history.archived, history.session.data, availableHistory, operatingCompanyId, orgReady, sessionKey])

  const persistExchange = useCallback(
    async (args: {
      userText: string
      attachmentNames?: string[]
      assistantText: string
      turnId: string
      historyRefs?: readonly AiChatHistoryReference[]
      earlierContextUnavailable?: boolean
      actorRequest: { scope: string | null }
      sources: ChatMessageSourceRef[]
      uiContext: unknown
      durationMs?: number
      model?: string | null
      actions?: ChatAction[]
      runId?: number
      guides?: GuideReference[]
      importTaskIds?: string[]
      recoveryPath?: ChatMessage["recoveryPath"]
      contextRecovery?: ChatMessage["contextRecovery"]
      retryOfTurnId?: string
      outputRequest?: ChatOutputRequest
      verification?: ReturnType<typeof assistantAnswer>["verification"]
    }) => {
      if (!sessionKey || !orgReady || operatingCompanyId == null || operatingCompanyId <= 0) return
      const { actorRequest } = args
      if (currentActorHistory.current !== actorRequest) return
      const result = await saveAssistantHistory({
        ensureSession: async () => undefined,
        isCurrent: () => currentActorHistory.current === actorRequest,
        appendUser: async () => { await appendMessage.mutateAsync({
          session_key: sessionKey,
          role: "user",
          content: args.userText,
          ui_context_json: JSON.stringify(args.uiContext ?? null),
          metadata: JSON.stringify({ turnId: args.turnId, ...(args.retryOfTurnId && { retryOfTurnId: args.retryOfTurnId }), ...(args.attachmentNames?.length ? { attachmentNames: args.attachmentNames } : {}), ...(args.historyRefs?.length ? { historyRefs: args.historyRefs } : {}) }),
        }) },
        appendAssistant: async () => { await appendMessage.mutateAsync({
          session_key: sessionKey,
          role: "assistant",
          content: args.assistantText,
          sources_json: JSON.stringify(args.sources),
          ui_context_json: JSON.stringify(args.uiContext ?? null),
          model: args.model ?? null,
          duration_ms: args.durationMs ?? null,
          ...assistantHistoryResult(args.verification, withStoredTurnMetadata(args.turnId, args.earlierContextUnavailable, withAssistantRecoveryMetadata(
            withGuideReferencesMetadata(
              withNativeActionsMetadata(
                args.actions?.length || args.runId != null
                  ? chatActionsToMetadata(
                      (args.actions ?? []).filter(
                        (action): action is Extract<ChatAction, { type: "draft" }> =>
                          action.type === "draft" && action.draft != null,
                      ),
                      args.runId,
                    )
                  : null,
                args.actions,
              ),
              args.guides,
            ),
            args.recoveryPath,
            args.contextRecovery,
          ), args.importTaskIds, args.retryOfTurnId, args.outputRequest)),
        }) },
      })
      if (result === "failed") setFailedHistoryScope(historyScope)
    },
    [appendMessage, operatingCompanyId, orgReady, sessionKey, historyScope],
  )

  const buildRequestContext = useCallback(
    (userText: string, questionGuide?: GuideDraft) => {
      const guideContext = questionGuide ? guideQuestionContext(questionGuide) : undefined
      const atCommands = [...new Set([...parseAtCommands(userText), ...(guideContext?.commands ?? workspaceScope.commands)])]
      const page = !guideContext && workspaceScope.usesCurrentPage && pageComposition?.page?.moduleId === module
        ? pageComposition.page : undefined
      const requestSelection = guideContext ? guideContext.selection : workspaceScope.selection
      return {
        atCommands,
        includeTypes: atCommandsToIncludeTypes(atCommands),
        uiContext: buildAiUiContext({
          pathname: guideContext?.pathname ?? workspaceScope.pathname,
          companyId: operatingCompanyId,
          activeTab: guideContext ? guideContext.activeTab : page?.pageId ?? (workspaceScope.usesCurrentPage ? activeTab : null),
          atCommands,
          selection: requestSelection && page?.pageId ? { ...requestSelection, activeTab: page.pageId } : requestSelection,
        }),
      }
    },
    [activeTab, operatingCompanyId, workspaceScope, pageComposition?.page, module],
  )

  const resolveActionDrafts = useCallback(
    async (userText: string, reducer: string, turnId: string, recoverOnly: boolean) => {
      if (!orgReady || !operatingCompanyId) throw new Error("Choose a company before requesting a draft.")
      const draftScope = currentHistoryScope.current
      const checkAccess = () => {
        const current = currentActionContext.current
        if (!actorHistoryScope || current.scopeKey !== actorHistoryScope || currentHistoryScope.current !== draftScope ||
            !current.canRequestOrder(reducer, recoverOnly))
          throw new Error("Order draft access is unavailable. Check your company and permissions.")
      }
      checkAccess()
      const receipt = await orderTurn(JSON.stringify([actorHistoryScope, orgId, operatingCompanyId, reducer]),
        userText, turnId, recoverOnly, window.sessionStorage)
      checkAccess()
      const response = await actionDraft.mutateAsync({
        companyId: operatingCompanyId,
        query: userText,
        turnId: receipt.id,
        recoverOnly,
        allowedReducers: [reducer],
        ...(requestedAgentId ? { agentId: requestedAgentId } : {}),
      }).catch(error => {
        if (!receipt.pending && !recoverOnly && ["failed", "denied"].includes(turnFailure(error))) receipt.finish()
        throw error
      })
      checkAccess()
      if (response.recoveredDraftId) {
        const draft = await fetchAiActionDraftPayload(orgId, operatingCompanyId, response.recoveredDraftId)
        checkAccess()
        if (!draft.elevated || draft.reducerName !== reducer || draft.sourceQuery !== userText) {
          throw new Error("The recovered proposal does not match the requested order.")
        }
        receipt.finish()
        return {
          actions: [{ type: "draft", id: `draft-${draft.draftId}`, label: draft.summary, draft }] as ChatAction[],
          runId: response.runId,
        }
      }
      if (recoverOnly || response.drafts.length !== 1 || response.drafts.some(draft => !draft.elevated || draft.reducerName !== reducer)) {
        throw new Error("The returned proposal does not match the requested order.")
      }
      const persisted = await persistActionDrafts.mutateAsync({
        drafts: response.drafts,
        sourceQuery: userText,
        uiContextJson: null,
      })
      receipt.finish()
      checkAccess()
      return {
        actions: persistedDraftsToChatActions(persisted, operatingCompanyId) as ChatAction[],
        runId: response.runId,
      }
    },
    [actionDraft, actorHistoryScope, operatingCompanyId, orgId, orgReady, persistActionDrafts, requestedAgentId],
  )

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
      onClearFollowUpAnchors: () => { clearFollowUpAnchors.current = sessionKey ?? null },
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
      access,
      actionContext,
      draftActions,
      actorHistoryScope,
      historyScope,
      citeSource,
      operatingCompanyId,
      props.config,
      sessionKey,
      module,
      orgId,
      nativeForms,
      navigationGuard,
      router,
    ],
  )

  const [reviewRequest, setReviewRequest] = useState<{ scope: string; request: ReviewRequest }>()
  const lowStockUnavailable = !access.canScanStock
    ? i18n.t("aiChat.deck.stockAccess")
    : selectedAgent.startsWith("local:") || historyRefs?.length || importTasks.focusedTask || workspaceScope.selection
      ? i18n.t("aiChat.deck.stockContext")
      : undefined

  const runTurn = useCallback(
    async (
      input: string | ChatSkillTurn | CashConfirmation,
      signal: AbortSignal,
      setProgress: (progress: TurnProgress, canStop?: boolean) => void,
      onDelta?: (delta: string) => void,
      guideRefs?: GuideReference[],
      questionGuide?: GuideDraft,
      hasUnsavedGuideEdits = false,
      turnId: string = crypto.randomUUID(),
      files: readonly File[] = [],
      restoredRunner?: RunnerReceipt,
      retryOfTurnId?: string,
      outputRequest?: ChatOutputRequest,
    ) => {
      if (!orgReady || operatingCompanyId == null || operatingCompanyId <= 0) {
        return {
          content: companiesQuery.isLoading
            ? i18n.t("aiChat.turn.loadingCompany")
            : i18n.t("aiChat.turn.companyRequired"),
          sources: [] as ChatMessageSourceRef[],
          attachmentsConsumed: false,
        }
      }
      if (!sessionKey || !actorHistoryScope || history.archived || !availableHistory) throw new Error("Open an active conversation before sending.")
      const userText = typeof input === "string" ? input : input.question
      const generationQuery = questionGuide
        ? guideDraftQuestion(questionGuide, userText, hasUnsavedGuideEdits)
        : outputQuery(userText, outputRequest)
      if (new TextEncoder().encode(generationQuery).length > 8 * 1024) {
        if (questionGuide) throw new Error(i18n.t("aiChat.output.tooLarge"))
        throw new Error(i18n.t("aiChat.history.inputTooLarge", { defaultValue: "Shorten your message before sending. You can attach a file separately." }))
      }
      const actorRequest = currentActorHistory.current
      const isCurrent = () => !signal.aborted && currentActorHistory.current === actorRequest &&
        currentActionContext.current.authorizationKey === access.authorizationKey
      const requireAccess = (allowed: boolean) => {
        if (!isCurrent() || !allowed) throw new Error("You do not have access to this request in the current workspace.")
      }
      const selectedReferences = questionGuide ? undefined : historyRefs
      const turnMeta = { turnId, actorRequest, historyRefs: selectedReferences, retryOfTurnId, outputRequest }
      const saveReply = (args: Omit<Parameters<typeof persistExchange>[0], keyof typeof turnMeta>) => {
        setProgress("saving_reply")
        return persistExchange({ ...turnMeta, ...args })
      }
      const started = performance.now()
      setPendingReview(null)
      if (typeof input !== "string" && "review" in input) {
        const { review } = input
        if (review !== pendingReview || review.scope !== reviewScope || !mayReview) {
          throw new Error("Request a new review in this conversation.")
        }
        setProgress("answering")
        const { content, runId } = await confirmCashReview(input, signal,
          () => isCurrent() && activeReviewScope.current === review.scope, reviewCash)
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        await saveReply({ userText, assistantText: content, sources: [], uiContext: null, runId })
        return { content, sources: [], runId }
      }
      if (typeof input !== "string") {
        if (lowStockUnavailable || !identity || outputRequest || files.length || questionGuide || restoredRunner || retryOfTurnId
          || input.skillKey !== "low_stock" || input.version !== 1
          || !Number.isFinite(input.inputs.threshold) || input.inputs.threshold < 0) {
          throw new Error(lowStockUnavailable ?? i18n.t("aiChat.deck.stockStandalone"))
        }
        await ensureSession(userText)
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[], attachmentsConsumed: false }
        setProgress("answering", true)
        requireAccess(access.canScanStock)
        const scan = await scanLowStock({ companyId: operatingCompanyId, threshold: input.inputs.threshold }, signal)
          .catch(error => {
            if (signal.aborted) return null
            throw error
          })
        if (!scan || !isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[], attachmentsConsumed: false }
        const reply = lowStockReply(scan, input, { organizationId: orgId, companyId: operatingCompanyId, identity })
        await saveReply({ userText, assistantText: reply.content, sources: reply.sources, uiContext: null })
        return reply
      }
      const localProviderSelected = selectedAgent.startsWith("local:")
      if (!localProviderSelected && !selectedRunner && !restoredRunner && !retryOfTurnId &&
          !files.length && !questionGuide && !guideRefs?.length && !outputRequest && !selectedReferences?.length &&
          !workspaceScope.selection && !scopedSelectionDraft && !importTasks.focusedTask) {
        const intent = reviewIntent(userText, currentActionContext.current.reviewedActions)
        if (intent) {
          const active = () => isCurrent() && currentHistoryScope.current === historyScope
          await ensureSession(userText)
          if (!active()) return { content: "", sources: [] as ChatMessageSourceRef[] }
          await saveReply({ userText, assistantText: intent.content, sources: [], uiContext: null })
          if (active() && intent.request) setReviewRequest({ scope: historyScope, request: intent.request })
          return { content: intent.content, sources: [] as ChatMessageSourceRef[] }
        }
      }
      if (retryOfTurnId && localProviderSelected) {
        throw new Error(i18n.t("aiChat.recovery.managedAgent", { defaultValue: "Choose a managed assistant to retry this question." }))
      }
      if (restoredRunner || localProviderSelected) {
        if (!runnerDiscovery?.enabled || (!restoredRunner && !selectedRunner)) {
          throw new Error("The selected local agent is unavailable. Reconnect its device or choose another agent.")
        }
        if (files.length || questionGuide || outputRequest || (scopedSelectionDraft && userText.includes(scopedSelectionDraft.text)) || (!restoredRunner && selectedReferences?.length)) {
          throw new Error("Use a managed agent for documents, guides, and conversation references.")
        }
        await ensureSession(userText)
        if (!isCurrent()) throw new Error("The conversation company changed.")
        setProgress("answering")
        let receipt = restoredRunner
        if (!receipt) {
          if (!selectedRunner) throw new Error("The selected local agent is unavailable.")
          const run = await startRunnerTurn({
            companyId: operatingCompanyId, conversationId: sessionKey, requestId: turnId, prompt: userText,
            deviceId: selectedRunner.device.deviceId, provider: selectedRunner.provider.provider,
          }, signal)
          receipt = { ...run, turnId, prompt: userText, label: selectedRunner.label, funding: selectedRunner.provider.funding }
        }
        const activeReceipt = receipt
        if (currentHistoryScope.current === historyScope) setReattachedAttempt(receipt.attemptId)
        try { window.sessionStorage.setItem(runnerReceiptKey, JSON.stringify(receipt)) } catch { /* Browser storage may be unavailable. */ }
        const showActivity = (activity: RunnerView["activity"], reconnecting: boolean) => {
          if (!signal.aborted && currentHistoryScope.current === historyScope) {
            setRunnerView({ scope: historyScope, view: { receipt: activeReceipt, activity, reconnecting } })
          }
        }
        showActivity(initialRunnerActivity(), false)
        const clearReceipt = () => {
          try {
            if (storedRunnerReceipt(runnerReceiptKey)?.attemptId === activeReceipt.attemptId) {
              window.sessionStorage.removeItem(runnerReceiptKey)
            }
          } catch { /* Browser storage may be unavailable. */ }
        }
        let verifiedActivity: RunnerView["activity"] | undefined
        const final = await followRunnerTurn(operatingCompanyId, receipt, signal, (activity, reconnecting) => {
          if (activity.terminal?.type === "verified") verifiedActivity = activity
          else showActivity(activity, reconnecting)
        })
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        if (final?.type === "cancelled") {
          clearReceipt()
          return { content: "", sources: [] as ChatMessageSourceRef[], stopped: true }
        }
        if (final?.type === "failed") {
          clearReceipt()
          throw new Error(final.message)
        }
        if (final?.type !== "verified") throw new Error("The local runner result is unconfirmed.")
        const answer = assistantAnswer({ answer: final.answer, sources: final.sources ?? [], run_id: final.run_id,
          verification: { outcome: "admitted", methods: ["runner_evidence"], limitations: [] } })
        const sources = answer.sources.map(mapRagSourceToChatSource)
        if (sources.some(source => source.url && !/^https?:\/\//i.test(source.url))) {
          throw new Error("A local runner source could not be verified.")
        }
        if (verifiedActivity) showActivity(verifiedActivity, false)
        // History is append-only. Once saving begins, reattach must not replay the exchange.
        clearReceipt()
        await saveReply({ userText, assistantText: answer.answer, sources, uiContext: null, model: receipt.label,
          runId: answer.run_id, verification: answer.verification })
        if (sources.length) clearFollowUpAnchors.current = null
        return { content: answer.answer, sources, runId: answer.run_id }
      }
      const attachments = await readChatAttachments(files)
      if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[], attachmentsConsumed: false }
      const attachmentNames = attachments.length ? attachments.map(file => file.name) : undefined
      const continuity = {
        chat_session_key: sessionKey,
        locale: i18n.resolvedLanguage ?? "en",
        history_refs: selectedReferences?.length ? [...selectedReferences] : undefined,
        ...(retryOfTurnId || clearFollowUpAnchors.current === sessionKey ? { clear_anchors: true } : {}),
      }
      await ensureSession(userText)
      if (!isCurrent()) throw new Error("The conversation company changed.")
      const selectedDocument = !questionGuide && scopedSelectionDraft && userText.includes(scopedSelectionDraft.text)
        ? scopedSelectionDraft
        : null
      if (selectedDocument) {
        if (attachments.length) throw new Error("Ask about text attachments separately from a managed spreadsheet selection.")
        if (!documentSelectionMatchesScope(selectedDocument.selection, orgId, operatingCompanyId)) {
          throw new Error("The company changed. Reopen the file before asking.")
        }
        if (selectedAgent !== "default" && requestedAgentId == null) {
          throw new Error("The selected AI agent is no longer available. Choose another agent.")
        }
        try {
          setProgress("answering", Boolean(onDelta))
          const answer = assistantAnswer(await rag.mutateAsync({
            // The authorized spreadsheet route accepts only these exact questions and no history context.
            query: selectedDocument.action === "explain"
              ? "Explain the selected spreadsheet cells."
              : "Check the selected spreadsheet cells for issues.",
            companyId: operatingCompanyId,
            signal,
            spreadsheet_selection: documentSelectionAnalysisReference(selectedDocument.selection),
            ...(requestedAgentId ? { agent_id: requestedAgentId } : {}),
          }))
          if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
          const sources = answer.sources.map(mapRagSourceToChatSource)
          await saveReply({ userText, assistantText: answer.answer, sources, uiContext: null, runId: answer.run_id, verification: answer.verification })
          if (selectedReferences?.length && isCurrent()) clearReferences(sessionKey)
          return { content: answer.answer, sources, runId: answer.run_id, earlierContextUnavailable: answer.earlierContextUnavailable, outputRequest, outputUnavailable: assistantOutputWithheld(answer.verification) }
        } catch (error) {
          if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
          const setup = assistantSetupFailure(error)
          if (!setup) throw error
          return { content: setup.message, recoveryPath: setup.recoveryPath, sources: [] as ChatMessageSourceRef[] }
        } finally {
          setProgress(undefined)
        }
      }
      const { includeTypes, uiContext } = buildRequestContext(userText, questionGuide)
      const turnPage = !questionGuide && workspaceScope.usesCurrentPage && pageComposition?.page?.moduleId === module ? pageComposition.page : undefined
      const focusedImport = questionGuide ? undefined : importTasks.focusedTask
      const importTaskRefs = focusedImport?.companyId === String(operatingCompanyId)
        ? [{ taskId: focusedImport.requestId, companyId: focusedImport.companyId }]
        : undefined
      const importTaskIds = importTaskRefs?.map(reference => reference.taskId)
      const useDirectReads = !outputRequest && !attachments.length && !questionGuide && !selectedReferences?.length
      if (!retryOfTurnId && useDirectReads && asksToContinueSavedImport(userText)) {
        const content = i18n.t("aiChat.recovery.chooseSavedImport", {
          defaultValue: "Choose a saved import for this company to pick up at its next step.",
        })
        const contextRecovery = "saved_import" as const
        await saveReply({ userText, assistantText: content, sources: [], uiContext, contextRecovery })
        return { content, sources: [], contextRecovery }
      }
      let planned: ReturnType<typeof directRead> | undefined
      if (plannerEnabled && useDirectReads && identity && !retryOfTurnId && !guideRefs?.length && !focusedImport &&
          !workspaceScope.selection && !scopedSelectionDraft && !uiContext?.explicit_record &&
          (selectedAgent === "default" || requestedAgentId) && !/^\s*[/@]/.test(userText) &&
          new TextEncoder().encode(userText).length <= 512) {
        const request = { companyId: operatingCompanyId, query: userText, locale: continuity.locale,
          module: module ?? undefined, agentId: requestedAgentId }
        const plan = await planChatRead(request, signal)
        if (!isCurrent() || currentHistoryScope.current !== historyScope) return { content: "", sources: [] as ChatMessageSourceRef[] }
        if (plan.plan === "unavailable" || plan.plan === "handoff") {
          const offer = plan.plan === "handoff" && activeReviewScope.current === reviewScope ? plan : null
          const content = offer
            ? "This report covers cash and mobile-money balances on one date. Check the date and estimate below. No review has started."
            : "A cash review is unavailable for this account or company. No review has started."
          await saveReply({ userText, assistantText: content, sources: [], uiContext })
          if (offer && isCurrent() && activeReviewScope.current === reviewScope) setPendingReview({ scope: reviewScope, input: request, offer })
          return { content, sources: [] }
        }
        planned = directRead(plan)
      }
      const supportRecord = useDirectReads && identity
        ? planned?.support ?? parseAssistantSupportRecord(userText)
        : undefined
      if (supportRecord && identity) {
        requireAccess(access.canReadRecord(supportRecord.kind))
        const result = await readAssistantSupportRecord(supportRecord, {
          organizationId: orgId, companyId: operatingCompanyId, actorIdentity: identity,
          locale: i18n.resolvedLanguage ?? "en", signal,
        })
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        await saveReply({ userText, assistantText: result.content, sources: result.sources, uiContext })
        return result
      }
      const workbookReview = useDirectReads && identity ? requestedWorkbookReview(userText) : undefined
      if (workbookReview) {
        requireAccess(access.canUseWorkbook)
        const result = await prepareAssistantWorkbook(workbookReview, { organizationId: orgId, companyId: operatingCompanyId }, signal)
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        await saveReply({ userText, assistantText: result.content, sources: result.sources, uiContext })
        return result
      }
      const domainRead = useDirectReads
        ? planned?.domain ?? parseAssistantDomainRead(userText, { farmEnabled: farmOperationsEnabled })
        : undefined
      if (domainRead) {
        requireAccess(access.canReadDomain(domainRead))
        const result = await readAssistantDomainRead(domainRead, {
          organizationId: orgId, companyId: operatingCompanyId, locale: i18n.resolvedLanguage ?? "en", signal,
        })
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        await saveReply({ userText, assistantText: result.content, sources: result.sources, uiContext })
        return result
      }
      const farmComparison = useDirectReads
        ? parseFarmComparisonRequest(userText)
        : undefined
      if (farmComparison && farmOperationsEnabled) {
        const locale = i18n.resolvedLanguage ?? "en"
        requireAccess(access.canReadFarm)
        const [firstId, secondId] = farmComparison
        const first = await readAssistantFarmMetrics(firstId, operatingCompanyId, locale, signal)
        const second = first && isCurrent()
          ? await readAssistantFarmMetrics(secondId, operatingCompanyId, locale, signal, first.asOf)
          : undefined
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        const content = first && second
          ? `${first.content}\n\n${second.content}`
          : "Both farm batches must be available in this company to compare their metrics."
        await saveReply({ userText, assistantText: content, sources: [], uiContext })
        return { content, sources: [] as ChatMessageSourceRef[] }
      }
      // Explicit order commands have one writer and one run. Attachments and
      // retries must never dispatch a new proposal.
      const orderReducer = useDirectReads && !isAssistantErrorQuestion(userText)
        ? requestedOrderReducer(userText) : undefined
      let presentationResolution = !orderReducer && !retryOfTurnId && useDirectReads && !isAssistantErrorQuestion(userText) && actionScope
        ? resolveAssistantActionRequest(userText, {
          scope: actionScope,
          module: workspaceScope.usesCurrentPage ? module : workspaceScope.pathname.split("/")[1],
          selection: workspaceScope.selection,
          allowedModules: allowedActionModules,
          allowedPageModules: ASSISTANT_PAGE_MODULES,
          page: turnPage,
        }) : undefined
      if (presentationResolution?.kind === "action") {
        if (!canDisplayAssistantAction(currentActionContext.current, presentationResolution.action)) {
          presentationResolution = { kind: "clarify", reason: "unavailable", candidates: [] }
        }
      }
      const presentation = presentationResolution ? assistantPresentationReply(presentationResolution, (key) => i18n.t(key)) : undefined
      if (presentation) {
        const farmAction = presentationResolution?.kind === "action"
          ? presentationResolution.action
          : undefined
        if (farmAction?.capabilityKey === "farm.batch.metrics" && farmAction.recordId) {
          const verified = await readAssistantFarmMetrics(
            farmAction.recordId, operatingCompanyId, i18n.resolvedLanguage ?? "en", signal,
          )
          if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
          presentation.content = verified?.content ?? "Farm metrics could not be read for this batch. Open its metrics to check access or retry."
        }
        await saveReply({ userText, assistantText: presentation.content, sources: presentation.sources, uiContext, actions: presentation.actions })
        return presentation
      }
      let draftRunId: number | undefined
      const turn = await coordinateAssistantTurn({
        isCurrent,
        answer: async () => {
          if (orderReducer) return undefined
          try {
            if (selectedAgent !== "default" && requestedAgentId == null) {
              throw new Error("The selected AI agent is no longer available. Choose another agent.")
            }
            setProgress("answering", Boolean(onDelta))
            if (!onDelta) return assistantAnswer(await rag.mutateAsync({
              query: generationQuery, companyId: operatingCompanyId,
              ...continuity,
              signal,
              include_types: includeTypes, ui_context: uiContext, guide_refs: guideRefs, import_task_refs: importTaskRefs,
              attachments,
              ...(requestedAgentId ? { agent_id: requestedAgentId } : {}),
            }))
            const explicitRecord = uiContext?.explicit_record === true
            // The live-record path already returns a verified complete reply.
            // Pick JSON before dispatch so a lost stream never reruns the turn.
            const response = await fetch(assistantRagPath(explicitRecord), {
              signal,
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                query: generationQuery, companyId: operatingCompanyId,
                ...continuity,
                ...(requestedAgentId ? { agent_id: requestedAgentId } : {}),
                ...(includeTypes.length ? { include_types: includeTypes } : {}),
                ...(uiContext ? { ui_context: uiContext } : {}),
                ...(guideRefs?.length ? { guide_refs: guideRefs } : {}),
                ...(importTaskRefs?.length ? { import_task_refs: importTaskRefs } : {}),
                ...(attachments.length ? { attachments } : {}),
              }),
            })
            // A missing reply does not establish the gateway outcome, so do not redispatch.
            return await readAssistantReply(response, explicitRecord ? "json" : "sse", (delta) => {
              if (isCurrent()) onDelta(delta)
            })
          } finally {
            setProgress(undefined)
          }
        },
        drafts: orderReducer ? async () => {
          setProgress("preparing_draft")
          try {
            if (selectedAgent !== "default" && requestedAgentId == null) {
              throw new Error("The selected AI agent is no longer available. Choose another agent.")
            }
            const result = await resolveActionDrafts(userText, orderReducer, retryOfTurnId ?? turnId, Boolean(retryOfTurnId))
            draftRunId = result.runId
            return result.actions
          } finally {
            setProgress(undefined)
          }
        } : undefined,
      })
      if ("kind" in turn) return { content: "", sources: [] as ChatMessageSourceRef[], attachmentsConsumed: false }
      const out = turn.answer.kind === "ready" ? turn.answer.value : undefined
      const sources = (out?.sources ?? []).map(mapRagSourceToChatSource)
      if (sources.length > 0) clearFollowUpAnchors.current = null
      const guides = out?.guides
      const taskStatuses = scopedImportTaskStatuses(out?.importTasks, { organizationId: orgId, companyId: operatingCompanyId, taskIds: importTaskIds ?? [] })
      const draftActions = turn.drafts.kind === "ready" ? turn.drafts.value : []
      const nativeActions = !outputRequest && actionScope ? modelNativeChatActions(out?.ui_actions ?? [], actionScope, userText, turnPage, {
        moduleId: uiContext?.module,
        sources,
      })
        .filter(card => canDisplayAssistantAction(currentActionContext.current, card.nativeAction)) : []
      const actions = [...draftActions, ...nativeActions]
      const failureText = (phase: "answer" | "draft", failure: AssistantTurnFailure) =>
        failure.setup?.message ?? failure.retryMessage ?? i18n.t(`aiChat.turn.${phase}.${failure.kind}`)
      if (turn.answer.kind !== "ready" && !turn.answer.setup && turn.drafts.kind === "not_requested") {
        throw new Error(failureText("answer", turn.answer))
      }
      const parts = turn.answer.kind === "ready" ? (out ? [out.answer] : []) : [failureText("answer", turn.answer)]
      const answerRecovery = turn.answer.kind !== "ready" ? turn.answer.setup : undefined
      const draftRecovery = turn.drafts.kind !== "ready" && turn.drafts.kind !== "not_requested" ? turn.drafts.setup : undefined
      if (turn.drafts.kind === "ready") {
        parts.push(draftActions.length ? i18n.t("aiChat.turn.reviewDrafts") : i18n.t("aiChat.turn.noDraft"))
      } else if (turn.drafts.kind !== "not_requested" && (!draftRecovery || draftRecovery.code !== answerRecovery?.code)) {
        parts.push(orderReducer === "create_sale_order" && turn.drafts.kind === "failed" && !turn.drafts.retryMessage
          ? i18n.t("aiChat.turn.salesOrderFields", {
              defaultValue: "Use a customer ID or a unique name in double quotes. Include pricelist, currency and warehouse IDs. For each line, use “Add 2 of product ID 47 in sales unit ID 6” with your own values. Sales determines prices and taxes.",
            })
          : failureText("draft", turn.drafts))
      }
      const recoveryPath = answerRecovery?.recoveryPath ?? draftRecovery?.recoveryPath
      const content = parts.join("\n\n")
      const runId = draftRunId ?? out?.run_id
      await saveReply({
        userText, attachmentNames, assistantText: content, sources, uiContext, guides, importTaskIds,
        earlierContextUnavailable: out?.earlierContextUnavailable,
        durationMs: Math.round(performance.now() - started), model: out?.model ?? null,
        actions: actions.length ? actions : undefined, runId, recoveryPath,
        verification: out?.verification, contextRecovery: out?.contextRecovery,
      })
      if (out && selectedReferences?.length && isCurrent()) clearReferences(sessionKey)
      return { content, outputRequest, outputUnavailable: !orderReducer && (!out || assistantOutputWithheld(out.verification)), attachmentsConsumed: turn.answer.kind === "ready" && !out?.contextRecovery, runId, sources, guides, recoveryPath, contextRecovery: out?.contextRecovery, importTaskIds, importTasks: taskStatuses, actions: actions.length ? actions : undefined, earlierContextUnavailable: out?.earlierContextUnavailable }
    },
    [plannerEnabled, pendingReview, reviewScope, mayReview, reviewCash, access, lowStockUnavailable, orgId, orgReady, identity, operatingCompanyId, selectedAgent, requestedAgentId, companiesQuery.isLoading, sessionKey, actorHistoryScope, history.archived, availableHistory, historyRefs, clearReferences, ensureSession, buildRequestContext, rag, resolveActionDrafts, persistExchange, actionScope, workspaceScope, module, allowedActionModules, pageComposition?.page, importTasks.focusedTask, scopedSelectionDraft, farmOperationsEnabled, runnerDiscovery?.enabled, selectedRunner, runnerReceiptKey, historyScope],
  )
  const sendTurn = useCallback(async (text: string | ChatSkillTurn | CashConfirmation, onDelta?: (delta: string) => void, turnId?: string, guideRefs?: GuideReference[], guide?: GuideDraft, hasUnsavedGuideEdits = false, files: readonly File[] = [], restoredRunner?: RunnerReceipt, retryOfTurnId?: string, outputRequest?: ChatOutputRequest) => {
    if (inFlight.current.has(historyScope) || inFlight.current.size >= 2) {
      throw new Error(i18n.t("aiChat.history.waitForReply", { defaultValue: "Wait for an Assistant response to finish before sending another message." }))
    }
    if (!restoredRunner && selectedAgent.startsWith("local:") && storedRunnerReceipt(runnerReceiptKey)) {
      throw new Error("Reconnect to the existing local run before sending another message.")
    }
    const request: InFlightTurn = {
      controller: new AbortController(),
      projection: (onDelta || restoredRunner || typeof text !== "string") && turnId ? { id: turnId, userText: typeof text === "string" ? text : text.question, content: "", timestamp: new Date(), settled: false } : undefined,
    }
    const setProgress = (progress: TurnProgress, canStop = false) => {
      if (request.controller.signal.aborted || inFlight.current.get(historyScope) !== request) return
      request.progress = progress
      request.canStop = canStop
      refreshSending(version => version + 1)
    }
    const deliverDelta = onDelta ? (delta: string) => {
      if (inFlight.current.get(historyScope) !== request) return
      const projection = request.projection
      if (projection) {
        // readAssistantStream bounds reply size before emitting any delta.
        request.projection = { ...projection, content: projection.content + delta }
        if (request.frame === undefined) {
          request.frame = requestAnimationFrame(() => {
            request.frame = undefined
            if (currentHistoryScope.current === historyScope) refreshSending(version => version + 1)
          })
        }
      }
      onDelta(delta)
    } : undefined
    const rememberTurn = (outcome: { reply: Awaited<ReturnType<typeof runTurn>> & { stopped?: boolean } } | { error: string }) => {
      if (!request.projection || inFlight.current.get(historyScope) !== request) return
      const recent = recentTurns.current
      recent.set(historyScope, { ...request.projection, ...outcome, settled: true })
      const oldest = recent.keys().next().value
      if (recent.size > MAX_RECENT_CHAT_TURNS && oldest !== undefined) recent.delete(oldest)
    }
    recentTurns.current.delete(historyScope)
    inFlight.current.set(historyScope, request)
    refreshSending(version => version + 1)
    try {
      const result = await runTurn(text, request.controller.signal, setProgress, deliverDelta, guideRefs, guide, hasUnsavedGuideEdits, turnId, files, restoredRunner, retryOfTurnId, outputRequest)
      const reply = request.stopped ? { content: "", sources: [], stopped: true } : result
      rememberTurn({ reply })
      return reply
    } catch (error) {
      rememberTurn({ error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      if (request.frame !== undefined) cancelAnimationFrame(request.frame)
      if (inFlight.current.get(historyScope) === request) {
        inFlight.current.delete(historyScope)
        refreshSending(version => version + 1)
      }
    }
  }, [historyScope, runTurn, selectedAgent, runnerReceiptKey])
  const reattachRunner = useCallback((receipt: RunnerReceipt) => {
    setReattachedAttempt(receipt.attemptId)
    void sendTurn(receipt.prompt, undefined, receipt.turnId, undefined, undefined, false, [], receipt).catch(() => undefined)
  }, [sendTurn])
  useEffect(() => {
    if (!props.open || !sessionKey || !availableHistory || history.archived || !runnerDiscovery?.enabled || inFlight.current.has(historyScope)) return
    const receipt = storedRunnerReceipt(runnerReceiptKey)
    if (receipt && receipt.attemptId !== reattachedAttempt) reattachRunner(receipt)
  }, [props.open, sessionKey, availableHistory, history.archived, runnerDiscovery?.enabled, historyScope, runnerReceiptKey, reattachedAttempt, reattachRunner])
  const stopReply = useCallback(() => {
    if (currentHistoryScope.current !== historyScope) return
    const request = inFlight.current.get(historyScope)
    if (!request?.canStop) return
    request.stopped = true
    request.canStop = false
    request.progress = undefined
    request.controller.abort()
    refreshSending(version => version + 1)
  }, [historyScope])
  const pendingTurn = inFlight.current.get(historyScope)
  const onSendMessage = useCallback((text: string, turnId?: string, files?: readonly File[], retryOfTurnId?: string, outputRequest?: ChatOutputRequest) => sendTurn(text, undefined, turnId, undefined, undefined, false, files, undefined, retryOfTurnId, outputRequest), [sendTurn])
  const onStreamMessage = useCallback<NonNullable<ComponentProps<typeof AIChatPanel>["onStreamMessage"]>>(
    (text, handlers, files) => sendTurn(text, handlers.onDelta, handlers.turnId, undefined, undefined, false, files, undefined, handlers.retryOfTurnId, handlers.outputRequest), [sendTurn],
  )

  const onGuideSaved = useCallback(async (guide: GuideDocument) => {
    const scope = currentActorHistory.current
    if (scope.scope !== actorHistoryScope || currentHistoryScope.current !== historyScope ||
      !sessionKey || !orgReady || operatingCompanyId == null || guide.companyId !== String(operatingCompanyId)) {
      throw new Error("The conversation scope changed")
    }
    await ensureSession()
    if (currentActorHistory.current !== scope || currentHistoryScope.current !== historyScope) throw new Error("The conversation scope changed")
    await appendMessage.mutateAsync({
      session_key: sessionKey,
      role: "assistant",
      content: "Saved a guide to the current company's knowledge library.",
      sources_json: "[]",
      metadata: guideReferencesMetadata(guide),
    })
  }, [appendMessage, ensureSession, operatingCompanyId, orgReady, sessionKey, actorHistoryScope, historyScope])

  const askAboutGuide = useCallback(async (guide: GuideDraft | GuideDocument, question: string, draftOverride?: GuideDraft) => {
    const scope = actorHistoryScope
    if (!scope || activeScope.current !== scope) throw new Error("The conversation scope changed")
    if (guide.companyId !== String(operatingCompanyId) || !sessionKey) throw new Error("Open the guide in the current company before asking a question.")
    let references: GuideReference[] | undefined
    let currentGuide = guide
    if (isSavedGuide(guide)) {
      currentGuide = await readAssistantGuide(guide, guide.companyId)
      if (activeScope.current !== scope) throw new Error("The company changed. Reopen the guide before asking.")
      references = [{ guideId: guide.guideId, revision: guide.revision }]
    }
    if (draftOverride) currentGuide = guideQuestionEdits(currentGuide, draftOverride)
    const reply = await sendTurn(question, undefined, undefined, references, currentGuide, Boolean(draftOverride))
    if (activeScope.current !== scope) throw new Error("The company changed while answering. Reopen the guide in the current company.")
    if (("stopped" in reply && reply.stopped) || ("outputUnavailable" in reply && reply.outputUnavailable)) throw new Error(i18n.t("aiChat.output.missing"))
    return reply.content
  }, [sendTurn, operatingCompanyId, actorHistoryScope, sessionKey])

  useEffect(() => guideConversation.register(askAboutGuide), [guideConversation.register, askAboutGuide])

  const conversation = availableHistory ? history.session.data : undefined
  const conversationTitle = conversation?.title?.trim() || i18n.t("aiChat.history.untitled", { defaultValue: "Untitled conversation" })
  const openRename = rename?.scope === historyScope ? rename : null
  const visibleHistoryError = historyCommandError?.scope === historyScope ? historyCommandError.message : null
  const setHistoryOpen = (open: boolean) => history.updateFilters({ open })
  const changeConversation = async (change: { archived: boolean } | { title: string }) => {
    if (!sessionKey || !conversation || inFlight.current.has(historyScope) || currentHistoryScope.current !== historyScope) return
    setHistoryCommandError(null)
    try {
      await updateChatSession.mutateAsync({ sessionKey, ...change })
      if (currentHistoryScope.current === historyScope) setRename(null)
    } catch (error) {
      if (currentHistoryScope.current === historyScope) setHistoryCommandError({
        scope: historyScope,
        message: error instanceof Error ? error.message : i18n.t("aiChat.history.updateFailed", { defaultValue: "The conversation could not be updated." }),
      })
    }
  }
  const historyActions = conversation ? (
    <div className="min-w-0 space-y-1">
      {openRename ? (
        <form className="flex flex-wrap items-center gap-1" onSubmit={event => {
          event.preventDefault()
          if (openRename.title.trim()) void changeConversation({ title: openRename.title.trim() })
        }}>
          <label className="sr-only" htmlFor="assistant-thread-title">{i18n.t("aiChat.history.threadTitle", { defaultValue: "Conversation title" })}</label>
          <input id="assistant-thread-title" value={openRename.title} maxLength={80} autoFocus
            className="h-8 min-w-0 max-w-full flex-1 rounded-md border bg-background px-2 text-sm"
            onChange={event => setRename({ scope: historyScope, title: event.target.value })}
          />
          <Button size="sm" type="submit" disabled={!openRename.title.trim() || updateChatSession.isPending}>{i18n.t("common.save")}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setRename(null)}>{i18n.t("common.cancel")}</Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" disabled={updateChatSession.isPending || inFlight.current.has(historyScope)}
            onClick={() => setRename({ scope: historyScope, title: conversationTitle })}>{i18n.t("aiChat.history.rename", { defaultValue: "Rename" })}</Button>
          <Button size="sm" variant="ghost" disabled={updateChatSession.isPending || inFlight.current.has(historyScope)}
            onClick={() => { void changeConversation({ archived: !history.archived }) }}>
            {history.archived ? i18n.t("aiChat.history.restore", { defaultValue: "Restore" }) : i18n.t("aiChat.history.archive", { defaultValue: "Archive" })}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => {
            if (!operatingCompanyId || !sessionKey) return
            const href = assistantHistoryLink({ companyId: operatingCompanyId, sessionKey })
            void navigator.clipboard.writeText(new URL(href, window.location.origin).href).then(
              () => toast.success(i18n.t("aiChat.history.linkCopied", { defaultValue: "Conversation link copied." })),
              () => toast.error(i18n.t("aiChat.history.linkFailed", { defaultValue: "The conversation link could not be copied." })),
            )
          }}>{i18n.t("aiChat.history.copyLink", { defaultValue: "Copy link" })}</Button>
        </div>
      )}
      {visibleHistoryError ? <p role="alert" className="max-w-full break-words text-xs text-destructive">{visibleHistoryError}</p> : null}
    </div>
  ) : null
  const historyModules = [...allowedActionModules, "ai-assistant"]
    .map(value => ({ value, label: historyModuleLabel(value) }))
  const historyEntries = (history.listUnavailable ? [] : history.list.data?.pages ?? []).flatMap(page => page.data).flatMap(row => {
    const key = row.sessionKey ?? row.session_key
    if (!key) return []
    const date = assistantSessionDate(row, !history.filters.search.trim() && history.filters.sort === "created")
    return [{
      key,
      title: row.title?.trim() || i18n.t("aiChat.history.untitled", { defaultValue: "Untitled conversation" }),
      moduleLabel: row.module ? historyModuleLabel(row.module) : undefined,
      timestamp: date?.toLocaleDateString(i18n.language, { month: "short", day: "numeric" }),
      excerpt: row.searchSnippet ?? undefined,
      messageId: row.searchMessageId ?? undefined,
    }]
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
      sendPending={Boolean(pendingTurn)}
      turnProjection={pendingTurn?.projection ?? recentTurns.current.get(historyScope)}
      turnProgress={pendingTurn?.progress}
      canOpenSkillSetup={canOpenSkillSetup}
      onStopReply={pendingTurn?.canStop ? stopReply : undefined}
      renderMessageActions={renderMessageActions}
      renderImportTask={importTasks.renderReceipt}
      renderCitation={renderCitation}
      composerContext={<>
        {composerContext}
        {mayReview && pendingReview?.scope === reviewScope && !pendingTurn &&
          <AssistantCashReview review={pendingReview} onCancel={() => setPendingReview(null)}
            onConfirm={confirmation => {
              void sendTurn(confirmation, undefined, crypto.randomUUID()).catch(() => {
                // In-flight turn errors are shown in the same conversation projection.
              })
            }} />}
        {canPropose && proposal?.scope === historyScope ? (
          <WorkflowProposalReview key={JSON.stringify([historyScope, proposal.text])}
            text={proposal.text} onReview={reviewWorkflow} onCancel={() => setProposal(null)} />
        ) : canPropose && /^\s*\/workflow(?:\s|$)/i.test(history.draft.value) ? (
          <Button type="button" size="sm" variant="outline" onClick={() => prepareWorkflow(history.draft.value)}>
            /workflow
          </Button>
        ) : null}
        {props.open && actionScope && reviewedActions.length > 0 && identity && operatingCompanyId && !selectedRunner &&
          !history.archived && !history.unavailable && <ReviewedModuleStep
            key={`${historyScope}:${access.authorizationKey}`} actorIdentity={identity} organizationId={orgId} companyId={operatingCompanyId}
            conversationKey={sessionKey} actions={reviewedActions} authorizationKey={access.authorizationKey}
            request={reviewRequest?.scope === historyScope ? reviewRequest.request : undefined}
            onRequestHandled={() => setReviewRequest(undefined)} />}
        {props.open && actionScope && access.canUseWorkbook && identity && operatingCompanyId && !selectedRunner && !history.archived ? (
          <AssistantWorkbookPicker
            key={historyScope}
            context={{ identity, organizationId: orgId, companyId: operatingCompanyId }}
          />
        ) : null}
        {discountComparison && operatingCompanyId && props.open ? (
          <AssistantDiscountComparison
            key={discountComparison.id}
            companyId={operatingCompanyId}
            productIds={discountComparison.productIds}
            onDismiss={() => clearDiscountComparison?.(discountComparison.id)}
          />
        ) : null}
        {runnerDiscovery?.enabled && operatingCompanyId ? <LocalRunnerControls
          key={historyScope}
          companyId={operatingCompanyId}
          devices={runnerDiscovery.devices}
          refresh={() => { void runnerQuery.refetch() }}
          selectedLabel={selectedRunner?.label}
          selectedFunding={selectedRunner?.provider.funding}
          view={currentRunnerView}
          reattach={!pendingTurn && currentRunnerView && !currentRunnerView.activity.terminal
            ? () => reattachRunner(currentRunnerView.receipt) : undefined}
        /> : null}
      </>}
      history={actorHistoryScope ? {
        open: history.filters.open,
        onNewChat: history.newChat,
        onToggle: () => setHistoryOpen(!history.filters.open),
        title: conversation ? conversationTitle : undefined,
        actions: historyActions,
        archived: history.archived,
        unavailable: !availableHistory,
        loading: history.session.isFetching || (Boolean(conversation) && history.messages.isPending),
        error: history.session.isError || history.messages.isError || history.anchorMissing,
        onRetry: () => {
          void history.session.refetch()
          if (history.session.data) void history.messages.refetch()
        },
        onLoadOlder: history.messages.hasNextPage ? () => history.messages.fetchNextPage({ throwOnError: true }) : undefined,
        loadingOlder: history.messages.isFetchingNextPage,
        onLatest: history.messages.hasEvictedLatest ? history.messages.resetToLatest : undefined,
        anchorMessageId: history.anchorMessageId,
        content: <ChatHistoryPanel
          entries={historyEntries}
          selectedKey={sessionKey}
          archived={history.filters.archived}
          onArchivedChange={archived => history.updateFilters({ archived })}
          search={history.filters.search}
          onSearchChange={search => history.updateFilters({ search, pinned: false })}
          sort={history.filters.sort}
          onSortChange={sort => history.updateFilters({ sort })}
          pins={{
            keys: history.filters.pins,
            only: history.filters.pinned,
            limit: MAX_ASSISTANT_PINS,
            onFilter: pinned => history.updateFilters({ pinned }),
            onToggle: history.togglePin,
          }}
          module={history.filters.module}
          modules={historyModules}
          onModuleChange={module => history.updateFilters({ module })}
          onSelect={entry => history.selectThread(entry.key, entry.messageId)}
          onNewChat={history.newChat}
          onBack={() => setHistoryOpen(false)}
          loading={history.list.isPending || history.list.isFetchingNextPage}
          error={history.list.isError}
          onRetry={() => { void history.list.refetch() }}
          onMore={history.list.hasNextPage ? () => { void history.list.fetchNextPage() } : undefined}
          actions={historyActions}
        />,
      } : undefined}
      composerRequest={pendingComposerRequest}
      onComposerRequestApplied={markComposerRequestApplied}
      modal={Boolean(errorQuestion)}
      historySaveFailed={failedHistoryScope === historyScope}
      overlayContent={<>
        {availableHistory ? referenceOverlay : null}
        <AssistantGuideHost request={availableHistory ? guideRequestInScope(openGuide, historyScope) : null} organizationId={orgId} companyId={operatingCompanyId ?? undefined}
          onClose={() => setOpenGuide(null)} onSaved={onGuideSaved} onAsk={askAboutGuide} />
        {sourcePreview?.scope === actorHistoryScope && organizationId ? (
          <DocumentViewerDialog organizationId={BigInt(organizationId)} documentId={sourcePreview.documentId}
            versionId={sourcePreview.versionId} onOpenChange={open => { if (!open) setSourcePreview(null) }} />
        ) : null}
      </>}
      contextOptions={contextOptions}
      selectedContext={activeScopeOption}
      onClearSelection={workspaceScope.selection ? selectionReporter?.clearSelection : undefined}
      onContextChange={setSelectedScope}
      agentOptions={runnerAgents.length ? [...chatAgents, ...runnerAgents] : chatAgents}
      selectedAgent={selectedAgent}
      onAgentChange={setSelectedAgent}
      lowStock={{ unavailableReason: lowStockUnavailable, run: (turn, turnId) => sendTurn(turn, undefined, turnId) }}
      onSendMessage={onSendMessage}
      onStreamMessage={onStreamMessage}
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

/** Header bell: unread notifications addressed to the signed-in user. */
function HeaderNotificationBell({ organizationId }: { organizationId: number }) {
  const { identity } = useErpSession()
  const orgId = BigInt(organizationId)
  const { data: messages = [] } = useMailMessages(orgId)
  const markNotificationRead = useMarkNotificationRead(orgId)
  const markAllNotificationsRead = useMarkAllNotificationsRead(orgId)
  const notifications = useMemo(
    () => recentNotifications(messages as unknown as Record<string, unknown>[], identity),
    [messages, identity],
  )
  return (
    <NotificationBell
      notifications={notifications}
      viewAllHref="/messages"
      itemHref={(n) => `/messages/${n.id}`}
      onNotificationOpen={(notification) => markNotificationRead.mutateAsync(notification.id)}
      onMarkAllRead={() => markAllNotificationsRead.mutateAsync()}
      isMarkingRead={markNotificationRead.isPending || markAllNotificationsRead.isPending}
    />
  )
}

function ModulesContent({
  children,
  planner,
  firstOrgProfile,
}: {
  children: ReactNode
  planner?: PlannerScope
  firstOrgProfile: boolean
}) {
  const [workspaceTool, setWorkspaceTool] = useState<"assistant" | "notebook" | null>(null)
  const [isAIChatDocked, setIsAIChatDocked] = useState(true)
  const [isNotebookDocked, setIsNotebookDocked] = useState(true)
  const [isJournalOpen, setIsJournalOpen] = useState(false)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const workspaceProfile = useWorkspaceProfile()
  const messagesVisible = isWorkspaceSurfaceVisible(workspaceProfile, "messages")
  const journalVisible = isWorkspaceSurfaceVisible(workspaceProfile, "journal")
  const notebookVisible = isWorkspaceSurfaceVisible(workspaceProfile, "notebook")
  const isAIChatOpen = workspaceTool === "assistant"
  const isNotebookOpen = notebookVisible && workspaceTool === "notebook"
  const dockRequest = isAIChatOpen && isAIChatDocked
    ? "assistant"
    : isNotebookOpen && isNotebookDocked ? "notebook" : null
  const { organizationId, identity } = useErpSession()
  const orgId = organizationId ?? 0
  const orgReady = organizationId != null && organizationId > 0
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const nativeFormScope = assistantHistoryScope(identity, organizationId, operatingCompanyId)
  const previousReaderScope = useRef(nativeFormScope)
  useEffect(() => {
    if (previousReaderScope.current && previousReaderScope.current !== nativeFormScope) {
      revokeOfflineReaders()
    }
    previousReaderScope.current = nativeFormScope
  }, [nativeFormScope])
  const farmOperationsEnabled = useFarmOperationsEnabled(operatingCompanyId)
  const nativeForms = useAssistantNativeFormController(nativeFormScope)
  const searchEvents = useWorkflowSearchEvents(nativeFormScope)
  useEffect(() => {
    const status = nativeForms.outcome?.status
    if (status === "opened") toast.info(i18n.t("aiChat.native.formOpened"))
    else if (status) toast.warning(i18n.t(status === "busy" ? "aiChat.native.formBusy" : "aiChat.native.formUnavailable"))
  }, [nativeForms.outcome])
  const approvalInboxCountQuery = useApprovalInboxCount(
    orgId,
    operatingCompanyId,
    orgReady,
  )
  const currentUserProfile = useCurrentUserProfile()

  const navBadges = useMemo(() => {
    const badges: Record<string, number> = {}
    if (approvalInboxCountQuery.count > 0) badges["/approvals"] = approvalInboxCountQuery.count
    return Object.keys(badges).length > 0 ? badges : undefined
  }, [approvalInboxCountQuery.count])

  const openAiChat = useCallback(() => {
    setIsAIChatDocked(true)
    setWorkspaceTool("assistant")
  }, [])
  const openNotebook = () => setWorkspaceTool("notebook")
  const closeTool = (tool: "assistant" | "notebook") =>
    setWorkspaceTool((current) => current === tool ? null : current)

  const [selectionDraft, setSelectionDraft] = useState<DocumentSelectionDraft | null>(null)
  const selectionImport = useRef<SelectionImportHandler | undefined>(undefined)
  const currentSelectionScope = useRef({ scope: nativeFormScope })
  if (currentSelectionScope.current.scope !== nativeFormScope) currentSelectionScope.current = { scope: nativeFormScope }
  useEffect(() => setSelectionDraft(current => current?.scope === nativeFormScope ? current : null), [nativeFormScope])
  const registerSelectionImport = useCallback((handler?: SelectionImportHandler) => {
    selectionImport.current = handler
    return () => { if (selectionImport.current === handler) selectionImport.current = undefined }
  }, [])
  const onDocumentSelectionAction = useCallback(async (
    action: DocumentSelectionAction, selection: DocumentSelection, signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted()
    const currentScope = currentSelectionScope.current
    if (!nativeFormScope || currentScope.scope !== nativeFormScope ||
      !documentSelectionMatchesScope(selection, organizationId, operatingCompanyId)) {
      throw new Error("Open the file in the current company to continue.")
    }
    if (!selection.source.versionId) throw new Error("The selected file has no saved version.")
    if (action === "prepare") {
      const handler = selectionImport.current
      if (!handler) throw new Error("Check your access to saved imports in the current company.")
      const preparation = documentSelectionPreparation(selection)
      const timeout = AbortSignal.timeout(20_000)
      const blob = await readDocumentSelectionFile(selection, signal ? AbortSignal.any([signal, timeout]) : timeout)
      signal?.throwIfAborted()
      if (currentSelectionScope.current !== currentScope || selectionImport.current !== handler)
        throw new Error("The import session changed. Reopen the file and try again.")
      await handler([new File([blob], selection.source.fileName, { type: selection.source.mimeType })], preparation)
      if (currentSelectionScope.current !== currentScope) throw new Error("The company changed while saving the import.")
    } else {
      const text = documentSelectionQuestion(action, selection)
      documentSelectionAnalysisReference(selection)
      setSelectionDraft({ scope: nativeFormScope, action, selection, id: crypto.randomUUID(), text })
    }
    openAiChat()
  }, [nativeFormScope, organizationId, operatingCompanyId, openAiChat])

  return (
    <AssistantNativeFormProvider value={nativeForms}>
    <DocumentSelectionActionsContext.Provider value={onDocumentSelectionAction}>
    <ErpAiChatControllerProvider open={openAiChat}>
      <DashboardWorkspace
        dockRequest={dockRequest}
        onOpenSearch={() => setIsSearchOpen(true)}
        onSignOut={performSignOut}
        userProfile={currentUserProfile.data}
        headerTools={<>{firstOrgProfile && <RealtimeStatus />}<SpecialistTools firstOrgProfile={firstOrgProfile} /></>}
        notifications={orgReady && messagesVisible ? <HeaderNotificationBell organizationId={orgId} /> : null}
        sidebar={(collapsed) => (
          <DashboardSidebar
            firstOrgProfile={firstOrgProfile}
            farmOperationsEnabled={farmOperationsEnabled}
            forceCollapsed={collapsed}
            navBadges={navBadges}
            onOpenJournal={journalVisible ? () => setIsJournalOpen(true) : undefined}
            onOpenNotebook={notebookVisible ? openNotebook : undefined}
            onOpenAIChat={openAiChat}
            aiChatOpen={isAIChatOpen}
          />
        )}
        overlays={({ container, docked, canDock }) => (
          <>
            <ErpAiChatPanel
              planner={planner}
              firstOrgProfile={firstOrgProfile}
              farmOperationsEnabled={farmOperationsEnabled}
              selectionDraft={selectionDraft}
              registerSelectionImport={registerSelectionImport}
              open={isAIChatOpen}
              onClose={() => closeTool("assistant")}
              workspaceHost={container}
              docked={docked === "assistant"}
              onDockToggle={canDock("assistant") ? () => setIsAIChatDocked((prev) => !prev) : undefined}
              onRevealChat={openAiChat}
              onRevealWorkspace={() => {
                setIsAIChatDocked(true)
                if (!canDock("assistant")) closeTool("assistant")
              }}
              config={{
                title: "Lumière Assistant",
                welcomeMessage: "Explore your business, prepare a draft, or turn an insight into a report.",
                placeholder: "Ask about your work or describe what you need...",
              }}
            />

            {notebookVisible && (
              <NotebookPanel
                open={isNotebookOpen}
                onClose={() => closeTool("notebook")}
                onAIChat={openAiChat}
                workspaceHost={container}
                docked={docked === "notebook"}
                onDockToggle={canDock("notebook") ? () => setIsNotebookDocked((prev) => !prev) : undefined}
                dataContext={{}}
              />
            )}

            {journalVisible && <JournalPanel open={isJournalOpen} onClose={() => setIsJournalOpen(false)} />}

            <ErpCommandPalette
              open={isSearchOpen}
              onOpenChange={setIsSearchOpen}
              firstOrgProfile={firstOrgProfile}
              farmOperationsEnabled={farmOperationsEnabled}
              recordHref={recordPageHref}
              renderWorkflowResults={renderWorkflowResults}
              onWorkflowSelect={searchEvents.onWorkflowSelect}
              onEmptySearch={searchEvents.onEmptySearch}
              onOpenAIChat={openAiChat}
              onOpenNotebook={notebookVisible ? openNotebook : undefined}
              onOpenJournal={journalVisible ? () => setIsJournalOpen(true) : undefined}
            />
          </>
        )}
      >
        {children}
      </DashboardWorkspace>
    </ErpAiChatControllerProvider>
    </DocumentSelectionActionsContext.Provider>
    </AssistantNativeFormProvider>
  )
}

export default function ModulesShell({
  children,
  planner,
  firstOrgProfile = false,
}: {
  children: ReactNode
  planner?: PlannerScope
  firstOrgProfile?: boolean
}) {
  return (
    <WorkspaceProfileProvider value="finance-alpha">
      <AssistantGuideConversationProvider>
      <Suspense fallback={null}>
        <ErpAiRouteContextProvider>
          <ChatterUploaderProvider value={useWebChatterUploader}>
            <EntityCurrencyBoundary>
              <ModulePageCompositionProvider>
                <WorkspaceCalendarChecks />
                <ModulesContent planner={planner} firstOrgProfile={firstOrgProfile}>{children}</ModulesContent>
              </ModulePageCompositionProvider>
            </EntityCurrencyBoundary>
          </ChatterUploaderProvider>
        </ErpAiRouteContextProvider>
      </Suspense>
      </AssistantGuideConversationProvider>
    </WorkspaceProfileProvider>
  )
}
