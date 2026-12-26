"use client"

import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react"
import type { ChatAction, ChatContext, ChatMessage, ChatMessageSourceRef } from "@lumiere/ui"
import type { ChatSkillTurn } from "@lumiere/ui/lib/ai-chat-types"
import { outputQuery, type ChatOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import { isSavedGuide, type GuideDocument, type GuideDraft, type GuideReference } from "@lumiere/ui/lib/assistant-guide-types"
import { atCommandsToIncludeTypes, buildAiUiContext, parseAtCommands } from "@lumiere/query-hooks/ai-ui-context"
import { persistedDraftsToChatActions, requestedOrderReducer } from "@lumiere/query-hooks/action-draft-intent"
import { savedChatTurn, useAppendAiChatMessage, useCreateAiChatSession, type AiChatHistoryReference } from "@lumiere/query-hooks/hooks/ai-memory"
import { useAiActionDraft } from "@lumiere/query-hooks/hooks/ai-harness"
import { fetchAiActionDraftPayload, usePersistGatewayActionDrafts } from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { useAiFinanceReview } from "@lumiere/query-hooks/hooks/ai-skills"
import { scanLowStock } from "@lumiere/query-hooks/hooks/ai-low-stock"
import type { AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import { i18n } from "@lumiere/i18n"
import { assistantAccess } from "@/lib/assistant-permissions"
import { guideDraftQuestion, guideQuestionContext, guideQuestionEdits, guideReferencesMetadata, readAssistantGuide, withGuideReferencesMetadata } from "@/lib/assistant-guides"
import { isAssistantErrorQuestion } from "@/lib/assistant-error-help"
import type { resolveAiWorkspaceScope } from "@/lib/ai-workspace-scope"
import { reviewIntent, type ReviewRequest } from "../../../lib/reviewed-action-intent"
import { orderTurn } from "@/lib/order-turn"
import { confirmCashReview, type CashConfirmation, type PendingReview } from "../assistant-cash-review"
import { lowStockReply } from "@/lib/assistant-low-stock"
import {
  assistantHistoryResult,
  turnFailure,
  withAssistantRecoveryMetadata,
} from "@/lib/assistant-turn"
import type { RunnerReceipt } from "@/lib/local-runner-state"
import { readChatAttachments } from "@/lib/ai-chat-attachments"
import { isImportReviewBriefQuestion } from "@/lib/import-review-brief"
import { useAssistantChat } from "@/lib/use-assistant-chat"
import { hasSavedChatMessage, saveAssistantHistory } from "@/lib/assistant-history"
import type { useAssistantChatHistory } from "@/lib/use-assistant-chat-history"
import type { useChatImportTasks } from "@/lib/chat-import-tasks"
import type { DocumentSelectionDraft } from "@/lib/document-selection-actions"
import { withNativeActionsMetadata } from "@/lib/assistant-native-actions"
import type { useModulePageComposition } from "@/lib/module-page-composition"
import {
  MAX_RECENT_CHAT_TURNS,
  storedRunnerReceipt,
  withStoredTurnMetadata,
  type InFlightTurn,
  type TurnProgress,
  type TurnProjection,
} from "./chat-helpers"
import {
  runLocalRunnerTurn,
  runSpreadsheetSelectionTurn,
  tryDirectReadOrPresentationTurn,
  type PersistExchangeArgs,
  type RunnerOption,
} from "./chat-direct-reads"
import { useRunnerViews } from "./chat-local-runner"
import { runRagAndDraftTurn } from "./chat-rag-turn"

type ActionContextRefValue = ReturnType<typeof assistantAccess> & {
  actionScope: AssistantActionScope | null
  scopeKey: string | null
  reviewedActions: Parameters<typeof reviewIntent>[1]
  pageComposition: ReturnType<typeof useModulePageComposition>
}

export interface UseErpAiChatTurnParams {
  open: boolean
  orgId: number
  orgReady: boolean
  identity: string | null | undefined
  operatingCompanyId: number | null | undefined
  companiesLoading: boolean
  module: string | null | undefined
  activeTab: string | null | undefined
  sessionKey: string | null | undefined
  actorHistoryScope: string | null
  historyScope: string
  availableHistory: boolean
  history: ReturnType<typeof useAssistantChatHistory>
  chatContext: ChatContext
  initialMessages: ChatMessage[]
  access: ReturnType<typeof assistantAccess>
  actionScope: AssistantActionScope | null
  allowedActionModules: readonly string[]
  currentActionContext: MutableRefObject<ActionContextRefValue>
  workspaceScope: ReturnType<typeof resolveAiWorkspaceScope>
  pageComposition: ReturnType<typeof useModulePageComposition>
  selectedAgent: string
  requestedAgentId: number | undefined
  runnerReceiptKey: string
  runnerEnabled: boolean
  selectedRunner: RunnerOption | undefined
  historyRefs: readonly AiChatHistoryReference[] | undefined
  clearReferences: (sessionKey: string) => void
  focusedImportTask: ReturnType<typeof useChatImportTasks>["focusedTask"]
  scopedSelectionDraft: DocumentSelectionDraft | null
  farmOperationsEnabled: boolean
  plannerEnabled: boolean
  reviewScope: string
  mayReview: boolean
  pendingReview: PendingReview | null
  setPendingReview: Dispatch<SetStateAction<PendingReview | null>>
  activeReviewScope: MutableRefObject<string | null>
  lowStockUnavailable: string | undefined
  setReviewRequest: Dispatch<SetStateAction<{ scope: string; request: ReviewRequest } | undefined>>
  currentHistoryScope: MutableRefObject<string>
  activeScope: MutableRefObject<string | null>
}

export function useErpAiChatTurn(params: UseErpAiChatTurnParams) {
  const {
    open, orgId, orgReady, identity, operatingCompanyId, companiesLoading, module, activeTab,
    sessionKey, actorHistoryScope, historyScope, availableHistory, history, chatContext,
    initialMessages, access, actionScope, allowedActionModules, currentActionContext,
    workspaceScope, pageComposition, selectedAgent, requestedAgentId, runnerReceiptKey,
    runnerEnabled, selectedRunner, historyRefs, clearReferences, focusedImportTask,
    scopedSelectionDraft, farmOperationsEnabled, plannerEnabled, reviewScope, mayReview,
    pendingReview, setPendingReview, activeReviewScope, lowStockUnavailable, setReviewRequest,
    currentHistoryScope, activeScope,
  } = params

  // A second SDK owner lets a background conversation finish independently.
  const owner = JSON.stringify([actorHistoryScope, access.authorizationKey])
  const primary = useAssistantChat(owner)
  const secondary = useAssistantChat(owner)
  const actionDraft = useAiActionDraft()
  const persistActionDrafts = usePersistGatewayActionDrafts(orgId, operatingCompanyId ?? 0)
  const createSession = useCreateAiChatSession(orgId, operatingCompanyId ?? null)
  const appendMessage = useAppendAiChatMessage(orgId, operatingCompanyId ?? null)
  const { mutateAsync: reviewCash } = useAiFinanceReview("finance_report_review")

  const { currentRunnerView, setRunnerView } = useRunnerViews(owner, historyScope)
  const [reattachedAttempt, setReattachedAttempt] = useState<string>()
  const [failedHistoryScope, setFailedHistoryScope] = useState<string | null>(null)
  const [, refreshSending] = useState(0)
  const inFlight = useRef(new Map<string, InFlightTurn>())
  const recentTurns = useRef(new Map<string, TurnProjection>())
  // Set when the user dismisses "Using: ..."; held until an answer with sources lands.
  const clearFollowUpAnchors = useRef<string | null>(null)
  const currentActorHistory = useRef({ scope: actorHistoryScope, authorizationKey: access.authorizationKey })
  if (currentActorHistory.current.scope !== actorHistoryScope || currentActorHistory.current.authorizationKey !== access.authorizationKey) {
    currentActorHistory.current = { scope: actorHistoryScope, authorizationKey: access.authorizationKey }
  }
  useEffect(() => {
    const requests = inFlight.current
    const recent = recentTurns.current
    return () => {
      for (const { controller } of requests.values()) controller.abort()
      requests.clear()
      recent.clear()
    }
  }, [actorHistoryScope, access.authorizationKey])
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
    async (args: PersistExchangeArgs) => {
      if (!sessionKey || !orgReady || operatingCompanyId == null || operatingCompanyId <= 0) return
      const { actorRequest } = args
      if (currentActorHistory.current !== actorRequest) return
      const drafts = args.actions?.filter(action => action.type === "draft" && action.draft != null)
      const actions = withNativeActionsMetadata(drafts?.length ? JSON.stringify({ actions: drafts }) : null, args.actions)
      const references = withGuideReferencesMetadata(actions, args.guides)
      const recovery = withAssistantRecoveryMetadata(references, args.recoveryPath, args.contextRecovery)
      const turn = withStoredTurnMetadata(args.turnId, args.earlierContextUnavailable, recovery, args.importTaskIds, args.retryOfTurnId, args.outputRequest, args.reviewBriefTaskId)
      const messages = {
        user: {
          content: args.userText,
          metadata: JSON.stringify({
            turnId: args.turnId, retryOfTurnId: args.retryOfTurnId,
            attachmentNames: args.attachmentNames, historyRefs: args.historyRefs,
          }),
        },
        assistant: {
          content: args.assistantText,
          sources_json: JSON.stringify(args.sources),
          model: args.model ?? null,
          duration_ms: args.durationMs ?? null,
          ...assistantHistoryResult(args.verification, turn, args),
        },
      }
      const append = (role: keyof typeof messages) => appendMessage.mutateAsync({
        session_key: sessionKey, role, ui_context_json: JSON.stringify(args.uiContext ?? null), ...messages[role],
      })
      const result = await saveAssistantHistory({
        ensureSession: async () => undefined,
        saved: async role => {
          const rows = await savedChatTurn(operatingCompanyId, sessionKey, args.turnId)
          return hasSavedChatMessage(rows, role, messages[role].content, messages[role].metadata)
        },
        isCurrent: () => currentActorHistory.current === actorRequest,
        appendUser: () => append("user"),
        appendAssistant: () => append("assistant"),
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
        ? pageComposition?.page ?? undefined : undefined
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
    [actionDraft, actorHistoryScope, currentActionContext, currentHistoryScope, operatingCompanyId, orgId, orgReady, persistActionDrafts, requestedAgentId],
  )

  const runTurn = useCallback(
    async (
      input: string | ChatSkillTurn | CashConfirmation,
      signal: AbortSignal,
      setProgress: (progress: TurnProgress, canStop?: boolean) => void,
      ask: ReturnType<typeof useAssistantChat>["ask"],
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
          content: companiesLoading ? i18n.t("aiChat.turn.loadingCompany") : i18n.t("aiChat.turn.companyRequired"),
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
      const saveReply = (args: Omit<PersistExchangeArgs, keyof typeof turnMeta>) => {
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
      if (!restoredRunner && !retryOfTurnId && !questionGuide && !outputRequest && !files.length
        && !selectedReferences?.length && isImportReviewBriefQuestion(userText, Boolean(focusedImportTask))) {
        await ensureSession(userText)
        if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
        const reviewBriefTaskId = focusedImportTask?.companyId === String(operatingCompanyId) ? focusedImportTask.requestId : undefined
        const contextRecovery = reviewBriefTaskId ? undefined : "saved_import" as const
        const content = reviewBriefTaskId ? i18n.t("aiChat.turn.importReviewBrief") : i18n.t("aiChat.turn.chooseImportReview")
        await saveReply({ userText, assistantText: content, sources: [], uiContext: null, reviewBriefTaskId, contextRecovery })
        return { content, sources: [] as ChatMessageSourceRef[], reviewBriefTaskId, contextRecovery }
      }
      const localProviderSelected = selectedAgent.startsWith("local:")
      if (!localProviderSelected && !selectedRunner && !restoredRunner && !retryOfTurnId &&
          !files.length && !questionGuide && !guideRefs?.length && !outputRequest && !selectedReferences?.length &&
          !workspaceScope.selection && !scopedSelectionDraft && !focusedImportTask) {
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
        return runLocalRunnerTurn({
          userText, turnId, sessionKey, operatingCompanyId, historyScope, runnerReceiptKey,
          runnerEnabled, selectedRunner, restoredRunner, files, questionGuide, outputRequest,
          scopedSelectionDraft, selectedReferences, signal, currentHistoryScope, clearFollowUpAnchors,
          isCurrent, ensureSession, setProgress, setReattachedAttempt, setRunnerView, saveReply,
        })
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
        return runSpreadsheetSelectionTurn({
          userText, selectedDocument, attachmentsCount: attachments.length, orgId, operatingCompanyId,
          selectedAgent, requestedAgentId, signal, ask, turnId, sessionKey, selectedReferences,
          outputRequest, isCurrent, setProgress, saveReply, clearReferences,
        })
      }
      const { includeTypes, uiContext } = buildRequestContext(userText, questionGuide)
      const turnPage = !questionGuide && workspaceScope.usesCurrentPage && pageComposition?.page?.moduleId === module ? (pageComposition?.page ?? undefined) : undefined
      const focusedImport = questionGuide ? undefined : focusedImportTask
      const importTaskRefs = focusedImport?.companyId === String(operatingCompanyId)
        ? [{ taskId: focusedImport.requestId, companyId: focusedImport.companyId }]
        : undefined
      const importTaskIds = importTaskRefs?.map(reference => reference.taskId)
      const useDirectReads = !outputRequest && !attachments.length && !questionGuide && !selectedReferences?.length
      // Explicit order commands have one writer and one run. Attachments and
      // retries must never dispatch a new proposal.
      const orderReducer = useDirectReads && !isAssistantErrorQuestion(userText)
        ? requestedOrderReducer(userText) : undefined
      const directResult = await tryDirectReadOrPresentationTurn({
        userText, useDirectReads, retryOfTurnId, plannerEnabled, identity, guideRefs,
        hasFocusedImport: Boolean(focusedImport), workspaceScope, scopedSelectionDraft, uiContext,
        selectedAgent, requestedAgentId, operatingCompanyId, orgId, locale: continuity.locale,
        module, historyScope, reviewScope, currentHistoryScope, activeReviewScope, setPendingReview,
        access, farmOperationsEnabled, orderReducer, actionScope, allowedActionModules, turnPage,
        currentActionContext, signal, isCurrent, requireAccess, saveReply,
      })
      if (directResult) return directResult

      return runRagAndDraftTurn({
        userText, generationQuery, turnId, retryOfTurnId, started, orgId, operatingCompanyId,
        sessionKey, selectedAgent, requestedAgentId, orderReducer, outputRequest, actionScope,
        turnPage, includeTypes, uiContext, guideRefs, importTaskRefs, importTaskIds, attachments,
        attachmentNames, continuity, selectedReferences, signal, ask, clearFollowUpAnchors,
        currentActionContext, isCurrent, setProgress, resolveActionDrafts, saveReply, clearReferences,
      })
    },
    [
      plannerEnabled, pendingReview, reviewScope, mayReview, reviewCash, access, lowStockUnavailable,
      orgId, orgReady, identity, operatingCompanyId, selectedAgent, requestedAgentId, companiesLoading,
      sessionKey, actorHistoryScope, history.archived, availableHistory, historyRefs, clearReferences,
      ensureSession, buildRequestContext, resolveActionDrafts, persistExchange, actionScope,
      workspaceScope, module, allowedActionModules, pageComposition?.page, focusedImportTask,
      scopedSelectionDraft, farmOperationsEnabled, runnerEnabled, selectedRunner, runnerReceiptKey,
      historyScope, activeReviewScope, currentActionContext, currentHistoryScope, setPendingReview, setReviewRequest, setRunnerView,
    ],
  )

  const sendTurn = useCallback(async (text: string | ChatSkillTurn | CashConfirmation, turnId?: string, guideRefs?: GuideReference[], guide?: GuideDraft, hasUnsavedGuideEdits = false, files: readonly File[] = [], restoredRunner?: RunnerReceipt, retryOfTurnId?: string, outputRequest?: ChatOutputRequest) => {
    if (inFlight.current.has(historyScope) || inFlight.current.size >= 2) {
      throw new Error(i18n.t("aiChat.history.waitForReply", { defaultValue: "Wait for an Assistant response to finish before sending another message." }))
    }
    if (!restoredRunner && selectedAgent.startsWith("local:") && storedRunnerReceipt(runnerReceiptKey)) {
      throw new Error("Reconnect to the existing local run before sending another message.")
    }
    const slot = [...inFlight.current.values()].some(turn => turn.slot === 0) ? 1 : 0
    const chat = slot === 0 ? primary : secondary
    const request: InFlightTurn = {
      slot,
      controller: new AbortController(),
      projection: turnId ? { id: turnId, userText: typeof text === "string" ? text : text.question, content: "", timestamp: new Date(), settled: false } : undefined,
    }
    const setProgress = (progress: TurnProgress, canStop = false) => {
      if (request.controller.signal.aborted || inFlight.current.get(historyScope) !== request) return
      request.progress = progress
      request.canStop = canStop
      refreshSending(version => version + 1)
    }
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
      const result = await runTurn(text, request.controller.signal, setProgress, chat.ask, guideRefs, guide, hasUnsavedGuideEdits, turnId, files, restoredRunner, retryOfTurnId, outputRequest)
      const reply = request.stopped !== undefined ? { content: request.stopped, sources: [], stopped: true } : result
      rememberTurn({ reply })
      return reply
    } catch (error) {
      rememberTurn({ error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      if (inFlight.current.get(historyScope) === request) {
        inFlight.current.delete(historyScope)
        chat.clear()
        refreshSending(version => version + 1)
      }
    }
  }, [historyScope, runTurn, selectedAgent, runnerReceiptKey, primary, secondary])
  const reattachRunner = useCallback((receipt: RunnerReceipt) => {
    setReattachedAttempt(receipt.attemptId)
    void sendTurn(receipt.prompt, receipt.turnId, undefined, undefined, false, [], receipt).catch(() => undefined)
  }, [sendTurn])
  useEffect(() => {
    if (!open || !sessionKey || !availableHistory || history.archived || !runnerEnabled || inFlight.current.has(historyScope)) return
    const receipt = storedRunnerReceipt(runnerReceiptKey)
    if (receipt && receipt.attemptId !== reattachedAttempt && receipt.attemptId !== currentRunnerView?.receipt.attemptId) {
      reattachRunner(receipt)
    }
  }, [open, sessionKey, availableHistory, history.archived, runnerEnabled, historyScope, runnerReceiptKey, reattachedAttempt, currentRunnerView?.receipt.attemptId, reattachRunner])
  const pendingTurn = inFlight.current.get(historyScope)
  const activeChat = pendingTurn?.slot === 1 ? secondary : primary
  const projection = pendingTurn?.projection
  const visibleTurn = projection
    ? { ...projection, content: activeChat.text(projection.id) }
    : recentTurns.current.get(historyScope)
  const canStop = pendingTurn && !pendingTurn.controller.signal.aborted && (activeChat.isLoading || pendingTurn.canStop)
  const stopReply = () => {
    if (!canStop || inFlight.current.get(historyScope) !== pendingTurn) return
    pendingTurn.stopped = visibleTurn?.content ?? ""
    pendingTurn.controller.abort()
    refreshSending(version => version + 1)
  }
  const onSendMessage = useCallback((text: string, turnId?: string, files?: readonly File[], retryOfTurnId?: string, outputRequest?: ChatOutputRequest) => sendTurn(text, turnId, undefined, undefined, false, files, undefined, retryOfTurnId, outputRequest), [sendTurn])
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
  }, [appendMessage, currentHistoryScope, ensureSession, operatingCompanyId, orgReady, sessionKey, actorHistoryScope, historyScope])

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
    const reply = await sendTurn(question, undefined, references, currentGuide, Boolean(draftOverride))
    if (activeScope.current !== scope) throw new Error("The company changed while answering. Reopen the guide in the current company.")
    if (("stopped" in reply && reply.stopped) || ("outputUnavailable" in reply && reply.outputUnavailable)) throw new Error(i18n.t("aiChat.output.missing"))
    return reply.content
  }, [activeScope, sendTurn, operatingCompanyId, actorHistoryScope, sessionKey])

  return {
    inFlight,
    recentTurns,
    clearFollowUpAnchors,
    failedHistoryScope,
    currentRunnerView,
    pendingTurn: inFlight.current.get(historyScope),
    sendTurn,
    reattachRunner,
    stopReply,
    onSendMessage,
    visibleTurn,
    canStop,
    turnProgress: pendingTurn && activeChat.isLoading ? "answering" as const : pendingTurn?.progress,
    onGuideSaved,
    askAboutGuide,
  }
}
