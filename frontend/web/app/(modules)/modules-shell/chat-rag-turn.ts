"use client"

import type { MutableRefObject } from "react"
import type { ChatAction, ChatMessageSourceRef } from "@lumiere/ui"
import type { ChatOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import type { GuideReference } from "@lumiere/ui/lib/assistant-guide-types"
import type { AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import type { buildAiUiContext } from "@lumiere/query-hooks/ai-ui-context"
import type { AiChatHistoryReference, useAiMemoryRag } from "@lumiere/query-hooks/hooks/ai-memory"
import { i18n } from "@lumiere/i18n"
import {
  assistantAnswer,
  assistantOutputWithheld,
  assistantRagPath,
  coordinateAssistantTurn,
  readAssistantReply,
  type AssistantTurnFailure,
} from "@/lib/assistant-turn"
import type { readChatAttachments } from "@/lib/ai-chat-attachments"
import { scopedImportTaskStatuses } from "@/lib/import-task-status"
import { canDisplayAssistantAction } from "@/lib/assistant-presentation-dispatcher"
import { modelNativeChatActions } from "@/lib/assistant-native-actions"
import type { useModulePageComposition } from "@/lib/module-page-composition"
import { mapRagSourceToChatSource, type TurnProgress } from "./chat-helpers"
import type { SaveReplyFn } from "./chat-direct-reads"

export async function runRagAndDraftTurn(params: {
  userText: string
  generationQuery: string
  turnId: string
  retryOfTurnId: string | undefined
  started: number
  orgId: number
  operatingCompanyId: number
  sessionKey: string
  selectedAgent: string
  requestedAgentId: number | undefined
  orderReducer: string | undefined
  outputRequest: ChatOutputRequest | undefined
  actionScope: AssistantActionScope | null
  turnPage: NonNullable<ReturnType<typeof useModulePageComposition>>["page"] | undefined
  includeTypes: string[]
  uiContext: ReturnType<typeof buildAiUiContext>
  guideRefs: GuideReference[] | undefined
  importTaskRefs: { taskId: string; companyId: string }[] | undefined
  importTaskIds: string[] | undefined
  attachments: Awaited<ReturnType<typeof readChatAttachments>>
  attachmentNames: string[] | undefined
  continuity: {
    chat_session_key: string
    locale: string
    history_refs: AiChatHistoryReference[] | undefined
    clear_anchors?: boolean
  }
  selectedReferences: readonly AiChatHistoryReference[] | undefined
  signal: AbortSignal
  onDelta: ((delta: string) => void) | undefined
  rag: ReturnType<typeof useAiMemoryRag>
  clearFollowUpAnchors: MutableRefObject<string | null>
  currentActionContext: MutableRefObject<Parameters<typeof canDisplayAssistantAction>[0]>
  isCurrent: () => boolean
  setProgress: (progress: TurnProgress, canStop?: boolean) => void
  resolveActionDrafts: (
    userText: string,
    reducer: string,
    turnId: string,
    recoverOnly: boolean,
  ) => Promise<{ actions: ChatAction[]; runId: number | undefined }>
  saveReply: SaveReplyFn
  clearReferences: (sessionKey: string) => void
}) {
  const {
    userText, generationQuery, turnId, retryOfTurnId, started, orgId, operatingCompanyId,
    sessionKey, selectedAgent, requestedAgentId, orderReducer, outputRequest, actionScope,
    turnPage, includeTypes, uiContext, guideRefs, importTaskRefs, importTaskIds, attachments,
    attachmentNames, continuity, selectedReferences, signal, onDelta, rag, clearFollowUpAnchors,
    currentActionContext, isCurrent, setProgress, resolveActionDrafts, saveReply, clearReferences,
  } = params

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
        if (!onDelta) {
          return assistantAnswer(await rag.mutateAsync({
            query: generationQuery, companyId: operatingCompanyId,
            ...continuity,
            signal,
            include_types: includeTypes, ui_context: uiContext, guide_refs: guideRefs, import_task_refs: importTaskRefs,
            attachments,
            ...(requestedAgentId ? { agent_id: requestedAgentId } : {}),
          }))
        }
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
  const taskStatuses = scopedImportTaskStatuses(out?.importTasks, {
    organizationId: orgId, companyId: operatingCompanyId, taskIds: importTaskIds ?? [],
  })
  const draftActions = turn.drafts.kind === "ready" ? turn.drafts.value : []
  const nativeActions = !outputRequest && actionScope ? modelNativeChatActions(out?.ui_actions ?? [], actionScope, userText, turnPage ?? undefined, {
    moduleId: uiContext?.module,
    sources,
  }).filter(card => canDisplayAssistantAction(currentActionContext.current, card.nativeAction)) : []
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
  return {
    content, outputRequest,
    outputUnavailable: !orderReducer && (!out || assistantOutputWithheld(out.verification)),
    attachmentsConsumed: turn.answer.kind === "ready" && !out?.contextRecovery,
    runId, sources, guides, recoveryPath, contextRecovery: out?.contextRecovery,
    importTaskIds, importTasks: taskStatuses, actions: actions.length ? actions : undefined,
    earlierContextUnavailable: out?.earlierContextUnavailable,
  }
}
