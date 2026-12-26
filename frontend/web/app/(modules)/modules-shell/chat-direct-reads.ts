"use client"

import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { ChatAction, ChatMessage, ChatMessageSourceRef } from "@lumiere/ui"
import type { ChatOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import type { GuideDraft, GuideReference } from "@lumiere/ui/lib/assistant-guide-types"
import { ASSISTANT_PAGE_MODULES, resolveAssistantActionRequest, type AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import type { useAssistantChat } from "@/lib/use-assistant-chat"
import type { AiChatHistoryReference } from "@lumiere/query-hooks/hooks/ai-memory"
import { i18n } from "@lumiere/i18n"
import { assistantAccess } from "@/lib/assistant-permissions"
import { isAssistantErrorQuestion } from "@/lib/assistant-error-help"
import type { resolveAiWorkspaceScope } from "@/lib/ai-workspace-scope"
import { parseFarmComparisonRequest, readAssistantFarmMetrics } from "@/lib/assistant-farm-metrics"
import { prepareAssistantWorkbook, requestedWorkbookReview } from "@/lib/assistant-workbook-review"
import { directRead } from "@/lib/assistant-read-plan"
import { planChatRead, type PendingReview } from "../assistant-cash-review"
import { parseAssistantDomainRead, readAssistantDomainRead } from "@/lib/assistant-domain-reads"
import { parseAssistantSupportRecord, readAssistantSupportRecord } from "@/lib/assistant-support-records"
import { assistantAnswer, assistantOutputWithheld, assistantSetupFailure } from "@/lib/assistant-turn"
import { followRunnerTurn, startRunnerTurn } from "@/lib/local-runner-client"
import type { localRunnerOptions, RunnerView } from "@/lib/local-runner-controls"
import { initialRunnerActivity, type RunnerReceipt } from "@/lib/local-runner-state"
import { asksToContinueSavedImport } from "@/lib/chat-import-task"
import {
  documentSelectionAnalysisReference,
  documentSelectionMatchesScope,
  type DocumentSelectionDraft,
} from "@/lib/document-selection-actions"
import { canDisplayAssistantAction } from "@/lib/assistant-presentation-dispatcher"
import { assistantPresentationReply } from "@/lib/assistant-native-actions"
import type { useModulePageComposition } from "@/lib/module-page-composition"
import type { buildAiUiContext } from "@lumiere/query-hooks/ai-ui-context"
import { mapRagSourceToChatSource, storedRunnerReceipt, type TurnProgress } from "./chat-helpers"
import type { ScopedRunnerView } from "./chat-local-runner"

export type PersistExchangeArgs = {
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
  requestId?: string
  guides?: GuideReference[]
  importTaskIds?: string[]
  reviewBriefTaskId?: string
  recoveryPath?: ChatMessage["recoveryPath"]
  contextRecovery?: ChatMessage["contextRecovery"]
  retryOfTurnId?: string
  outputRequest?: ChatOutputRequest
  verification?: ReturnType<typeof assistantAnswer>["verification"]
}

export type SaveReplyFn = (
  args: Omit<PersistExchangeArgs, "turnId" | "actorRequest" | "historyRefs" | "retryOfTurnId" | "outputRequest">,
) => Promise<void>

export type RunnerOption = ReturnType<typeof localRunnerOptions>[number]

export async function runLocalRunnerTurn(params: {
  userText: string
  turnId: string
  sessionKey: string
  operatingCompanyId: number
  historyScope: string
  runnerReceiptKey: string
  runnerEnabled: boolean
  selectedRunner: RunnerOption | undefined
  restoredRunner: RunnerReceipt | undefined
  files: readonly File[]
  questionGuide: GuideDraft | undefined
  outputRequest: ChatOutputRequest | undefined
  scopedSelectionDraft: DocumentSelectionDraft | null
  selectedReferences: readonly AiChatHistoryReference[] | undefined
  signal: AbortSignal
  currentHistoryScope: MutableRefObject<string>
  clearFollowUpAnchors: MutableRefObject<string | null>
  isCurrent: () => boolean
  ensureSession: (question?: string) => Promise<void>
  setProgress: (progress: TurnProgress, canStop?: boolean) => void
  setReattachedAttempt: Dispatch<SetStateAction<string | undefined>>
  setRunnerView: (update: ScopedRunnerView) => void
  saveReply: SaveReplyFn
}) {
  const {
    userText, turnId, sessionKey, operatingCompanyId, historyScope, runnerReceiptKey,
    runnerEnabled, selectedRunner, restoredRunner, files, questionGuide, outputRequest,
    scopedSelectionDraft, selectedReferences, signal, currentHistoryScope, clearFollowUpAnchors,
    isCurrent, ensureSession, setProgress, setReattachedAttempt, setRunnerView, saveReply,
  } = params
  if (!runnerEnabled || (!restoredRunner && !selectedRunner)) {
    throw new Error("The selected local agent is unavailable. Reconnect its device or choose another agent.")
  }
  if (
    files.length || questionGuide || outputRequest ||
    (scopedSelectionDraft && userText.includes(scopedSelectionDraft.text)) ||
    (!restoredRunner && selectedReferences?.length)
  ) {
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
  let latestActivity = initialRunnerActivity()
  const showActivity = (activity: RunnerView["activity"], reconnecting: boolean, detached = false) => {
    latestActivity = activity
    // Keep background thread activity, but never project it after the actor or grants change.
    if (isCurrent()) {
      setRunnerView({ scope: historyScope, view: { receipt: activeReceipt, activity, reconnecting, detached } })
    }
  }
  showActivity(latestActivity, false)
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
  }).catch((error: unknown) => {
    showActivity(latestActivity, false, true)
    throw error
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
  if (final?.type !== "verified") {
    showActivity(latestActivity, false, true)
    throw new Error("The local runner result is unconfirmed.")
  }
  const answer = assistantAnswer({
    answer: final.answer, sources: final.sources ?? [], run_id: final.run_id,
    verification: { outcome: "admitted", methods: ["runner_evidence"], limitations: [] },
  })
  const sources = answer.sources.map(mapRagSourceToChatSource)
  if (sources.some(source => source.url && !/^https?:\/\//i.test(source.url))) {
    throw new Error("A local runner source could not be verified.")
  }
  if (verifiedActivity) showActivity(verifiedActivity, false)
  // History is append-only. Once saving begins, reattach must not replay the exchange.
  clearReceipt()
  await saveReply({
    userText, assistantText: answer.answer, sources, uiContext: null, model: receipt.label,
    runId: answer.run_id, verification: answer.verification,
  })
  if (sources.length) clearFollowUpAnchors.current = null
  return { content: answer.answer, sources, runId: answer.run_id }
}

export async function runSpreadsheetSelectionTurn(params: {
  userText: string
  selectedDocument: DocumentSelectionDraft
  turnId: string
  attachmentsCount: number
  orgId: number
  operatingCompanyId: number
  selectedAgent: string
  requestedAgentId: number | undefined
  signal: AbortSignal
  ask: ReturnType<typeof useAssistantChat>["ask"]
  sessionKey: string
  selectedReferences: readonly AiChatHistoryReference[] | undefined
  outputRequest: ChatOutputRequest | undefined
  isCurrent: () => boolean
  setProgress: (progress: TurnProgress, canStop?: boolean) => void
  saveReply: SaveReplyFn
  clearReferences: (sessionKey: string) => void
}) {
  const {
    userText, selectedDocument, attachmentsCount, orgId, operatingCompanyId, selectedAgent,
    requestedAgentId, signal, ask, turnId, sessionKey, selectedReferences, outputRequest,
    isCurrent, setProgress, saveReply, clearReferences,
  } = params
  if (attachmentsCount) throw new Error("Ask about text attachments separately from a managed spreadsheet selection.")
  if (!documentSelectionMatchesScope(selectedDocument.selection, orgId, operatingCompanyId)) {
    throw new Error("The company changed. Reopen the file before asking.")
  }
  if (selectedAgent !== "default" && requestedAgentId == null) {
    throw new Error("The selected AI agent is no longer available. Choose another agent.")
  }
  try {
    const answer = await ask({
      // The authorized spreadsheet route accepts only these exact questions and no history context.
      query: selectedDocument.action === "explain"
        ? "Explain the selected spreadsheet cells."
        : "Check the selected spreadsheet cells for issues.",
      companyId: operatingCompanyId,
      spreadsheet_selection: documentSelectionAnalysisReference(selectedDocument.selection),
      ...(requestedAgentId ? { agent_id: requestedAgentId } : {}),
    }, turnId, signal)
    if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
    const sources = answer.sources.map(mapRagSourceToChatSource)
    await saveReply({ userText, assistantText: answer.answer, sources, uiContext: null, runId: answer.run_id, model: answer.model, requestId: answer.requestId, verification: answer.verification })
    if (selectedReferences?.length && isCurrent()) clearReferences(sessionKey)
    return {
      content: answer.answer, sources, runId: answer.run_id,
      earlierContextUnavailable: answer.earlierContextUnavailable,
      outputRequest, outputUnavailable: assistantOutputWithheld(answer.verification),
    }
  } catch (error) {
    if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
    const setup = assistantSetupFailure(error)
    if (!setup) throw error
    return { content: setup.message, recoveryPath: setup.recoveryPath, sources: [] as ChatMessageSourceRef[] }
  } finally {
    setProgress(undefined)
  }
}

export async function tryDirectReadOrPresentationTurn(params: {
  userText: string
  useDirectReads: boolean
  retryOfTurnId: string | undefined
  plannerEnabled: boolean
  identity: string | null | undefined
  guideRefs: GuideReference[] | undefined
  hasFocusedImport: boolean
  workspaceScope: ReturnType<typeof resolveAiWorkspaceScope>
  scopedSelectionDraft: DocumentSelectionDraft | null
  uiContext: ReturnType<typeof buildAiUiContext>
  selectedAgent: string
  requestedAgentId: number | undefined
  operatingCompanyId: number
  orgId: number
  locale: string
  module: string | null | undefined
  historyScope: string
  reviewScope: string
  currentHistoryScope: MutableRefObject<string>
  activeReviewScope: MutableRefObject<string | null>
  setPendingReview: Dispatch<SetStateAction<PendingReview | null>>
  access: ReturnType<typeof assistantAccess>
  farmOperationsEnabled: boolean
  orderReducer: string | undefined
  actionScope: AssistantActionScope | null
  allowedActionModules: readonly string[]
  turnPage: NonNullable<ReturnType<typeof useModulePageComposition>>["page"] | undefined
  currentActionContext: MutableRefObject<Parameters<typeof canDisplayAssistantAction>[0]>
  signal: AbortSignal
  isCurrent: () => boolean
  requireAccess: (allowed: boolean) => void
  saveReply: SaveReplyFn
}) {
  const {
    userText, useDirectReads, retryOfTurnId, plannerEnabled, identity, guideRefs, hasFocusedImport,
    workspaceScope, scopedSelectionDraft, uiContext, selectedAgent, requestedAgentId,
    operatingCompanyId, orgId, locale, module, historyScope, reviewScope, currentHistoryScope,
    activeReviewScope, setPendingReview, access, farmOperationsEnabled, orderReducer, actionScope,
    allowedActionModules, turnPage, currentActionContext, signal, isCurrent, requireAccess, saveReply,
  } = params

  if (!retryOfTurnId && useDirectReads && asksToContinueSavedImport(userText)) {
    const content = i18n.t("aiChat.recovery.chooseSavedImport", {
      defaultValue: "Choose a saved import for this company to pick up at its next step.",
    })
    const contextRecovery = "saved_import" as const
    await saveReply({ userText, assistantText: content, sources: [], uiContext, contextRecovery })
    return { content, sources: [] as ChatMessageSourceRef[], contextRecovery }
  }

  let planned: ReturnType<typeof directRead> | undefined
  if (
    plannerEnabled && useDirectReads && identity && !retryOfTurnId && !guideRefs?.length && !hasFocusedImport &&
    !workspaceScope.selection && !scopedSelectionDraft && !uiContext?.explicit_record &&
    (selectedAgent === "default" || requestedAgentId) && !/^\s*[/@]/.test(userText) &&
    new TextEncoder().encode(userText).length <= 512
  ) {
    const request = { companyId: operatingCompanyId, query: userText, locale, module: module ?? undefined, agentId: requestedAgentId }
    const plan = await planChatRead(request, signal)
    if (!isCurrent() || currentHistoryScope.current !== historyScope) return { content: "", sources: [] as ChatMessageSourceRef[] }
    if (plan.plan === "unavailable" || plan.plan === "handoff") {
      const offer = plan.plan === "handoff" && activeReviewScope.current === reviewScope ? plan : null
      const content = offer
        ? "This report covers cash and mobile-money balances on one date. Check the date and estimate below. No review has started."
        : "A cash review is unavailable for this account or company. No review has started."
      await saveReply({ userText, assistantText: content, sources: [], uiContext })
      if (offer && isCurrent() && activeReviewScope.current === reviewScope) setPendingReview({ scope: reviewScope, input: request, offer })
      return { content, sources: [] as ChatMessageSourceRef[] }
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

  const farmComparison = useDirectReads ? parseFarmComparisonRequest(userText) : undefined
  if (farmComparison && farmOperationsEnabled) {
    const activeLocale = i18n.resolvedLanguage ?? "en"
    requireAccess(access.canReadFarm)
    const [firstId, secondId] = farmComparison
    const first = await readAssistantFarmMetrics(firstId, operatingCompanyId, activeLocale, signal)
    const second = first && isCurrent()
      ? await readAssistantFarmMetrics(secondId, operatingCompanyId, activeLocale, signal, first.asOf)
      : undefined
    if (!isCurrent()) return { content: "", sources: [] as ChatMessageSourceRef[] }
    const content = first && second
      ? `${first.content}\n\n${second.content}`
      : "Both farm batches must be available in this company to compare their metrics."
    await saveReply({ userText, assistantText: content, sources: [], uiContext })
    return { content, sources: [] as ChatMessageSourceRef[] }
  }

  let presentationResolution = !orderReducer && !retryOfTurnId && useDirectReads && !isAssistantErrorQuestion(userText) && actionScope
    ? resolveAssistantActionRequest(userText, {
      scope: actionScope,
      module: workspaceScope.usesCurrentPage ? module : workspaceScope.pathname.split("/")[1],
      selection: workspaceScope.selection,
      allowedModules: allowedActionModules,
      allowedPageModules: ASSISTANT_PAGE_MODULES,
      page: turnPage ?? undefined,
    }) : undefined
  if (presentationResolution?.kind === "action") {
    if (!canDisplayAssistantAction(currentActionContext.current, presentationResolution.action)) {
      presentationResolution = { kind: "clarify", reason: "unavailable", candidates: [] }
    }
  }
  const presentation = presentationResolution ? assistantPresentationReply(presentationResolution, (key) => i18n.t(key)) : undefined
  if (presentation) {
    const farmAction = presentationResolution?.kind === "action" ? presentationResolution.action : undefined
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

  return undefined
}
