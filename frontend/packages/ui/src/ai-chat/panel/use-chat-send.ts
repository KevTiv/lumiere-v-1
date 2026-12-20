"use client"

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react"
import type { AIChatConfig, ChatAction, ChatActionDraftPayload, ChatContext, ChatMessage, ChatMessageSourceRef, ChatSkillTurn } from "@/lib/ai-chat-types"
import { useTranslation } from "@lumiere/i18n"
import type { ChatOutputFormat, ChatOutputRequest } from "../../lib/chat-outputs"
import type { ComposerSkill, LowStockChoice, useChatSkillDraft } from "../use-chat-skills"
import type { AIChatPanelProps, ChatReply, LocalChatMessage } from "./types"

export interface UseChatSendParams {
  input: string
  setInput: (value: SetStateAction<string>) => void
  hasExternalDraft: boolean
  readOnly: boolean
  historyLoading?: boolean
  isLoading: boolean
  setIsLoading: Dispatch<SetStateAction<boolean>>
  sendPending?: boolean
  sendAttempt: MutableRefObject<object | null>
  slashActive: boolean
  blocked: boolean
  stock: LowStockChoice | undefined
  threshold: number | undefined
  selectedSkills: readonly ComposerSkill[]
  skillDraft: ReturnType<typeof useChatSkillDraft>
  lowStock: AIChatPanelProps["lowStock"]
  onSendMessage: AIChatPanelProps["onSendMessage"]
  onStreamMessage: AIChatPanelProps["onStreamMessage"]
  messages: readonly LocalChatMessage[]
  canRequestOutput: boolean
  outputFormat: ChatOutputFormat
  setOutputFormat: Dispatch<SetStateAction<ChatOutputFormat>>
  context?: ChatContext
  conversationKey?: string
  attachmentFiles: File[]
  fileScope: string
  currentFileScope: MutableRefObject<string>
  active: MutableRefObject<boolean>
  atBottom: MutableRefObject<boolean>
  setMessages: Dispatch<SetStateAction<LocalChatMessage[]>>
  setSendError: Dispatch<SetStateAction<string | null>>
  setEarlierContextUnavailable: Dispatch<SetStateAction<boolean>>
  setShowJumpToLatest: Dispatch<SetStateAction<boolean>>
  setStreamingTurnId: Dispatch<SetStateAction<string | null>>
  setStopping: Dispatch<SetStateAction<boolean>>
  setAttachmentDraft: Dispatch<SetStateAction<{ scope: string; files: File[] }>>
}

export function useChatSend(params: UseChatSendParams) {
  const { t } = useTranslation()
  const {
    input, setInput, hasExternalDraft, readOnly, historyLoading, isLoading, setIsLoading,
    sendPending, sendAttempt, slashActive, blocked, stock, threshold, selectedSkills,
    skillDraft, lowStock, onSendMessage, onStreamMessage, messages, canRequestOutput,
    outputFormat, setOutputFormat, context, conversationKey, attachmentFiles, fileScope,
    currentFileScope, active, atBottom, setMessages, setSendError, setEarlierContextUnavailable,
    setShowJumpToLatest, setStreamingTurnId, setStopping, setAttachmentDraft,
  } = params

  return async (retry?: { turnId: string; question: string }) => {
    const submittedInput = retry?.question ?? input
    const hasContent = Boolean(submittedInput.trim()) || (!retry && selectedSkills.length > 0)
    if (readOnly || historyLoading || !hasContent || isLoading || sendPending || sendAttempt.current || (!retry && (slashActive || blocked))) return
    const turnId = crypto.randomUUID()
    const skillTurn: ChatSkillTurn | undefined = !retry && stock && threshold !== undefined ? {
      skillKey: "low_stock",
      version: 1,
      inputs: { threshold },
      question: t("aiChat.deck.stockQuestion", { threshold }),
    } : undefined
    const dispatch = skillTurn && lowStock ? () => lowStock.run(skillTurn, turnId) : onSendMessage
    const outputRequest: ChatOutputRequest | undefined = retry
      ? messages.find(message => message.role === "assistant" && message.metadata?.turnId === retry.turnId)?.metadata?.outputRequest
      : canRequestOutput && outputFormat !== "answer"
        ? { format: outputFormat, module: context?.module ?? "general", workflow: context?.activeTab }
        : undefined
    const submittedFiles = attachmentFiles
    const submittedScope = fileScope
    const attempt = {}
    sendAttempt.current = attempt
    const isCurrentSubmission = () => active.current && currentFileScope.current === submittedScope && sendAttempt.current === attempt
    const finishDraft = (reply: ChatReply) => {
      if (reply.attachmentsConsumed === false || reply.stopped || reply.contextRecovery || reply.outputUnavailable) {
        if (!retry && (hasExternalDraft || isCurrentSubmission())) setInput(current => current === "" ? submittedInput : current)
        return
      }
      if (!retry && selectedSkills.length) skillDraft.replace([])
      if (isCurrentSubmission()) {
        if (!retry && outputRequest) setOutputFormat("answer")
        setAttachmentDraft({ scope: submittedScope, files: [] })
      }
    }

    const userMessage: ChatMessage = {
      id: `${turnId}:user`,
      metadata: { turnId },
      role: "user",
      content: skillTurn?.question ?? retry?.question ?? [input.trim(), ...selectedSkills.map(skill => skill.prompt)].filter(Boolean).join("\n\n"),
      attachmentNames: submittedFiles.length ? submittedFiles.map(file => file.name) : undefined,
      timestamp: new Date(),
    }

    setMessages((prev) => [...prev.slice(-12), userMessage])
    setSendError(null)
    setEarlierContextUnavailable(false)
    atBottom.current = true
    setShowJumpToLatest(false)
    if (!retry) setInput("")
    setIsLoading(true)

    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now()
    let streamFrame: number | undefined
    try {
      let assistantMessage: ChatMessage

      if (onStreamMessage && !skillTurn) {
        const assistantId = `${turnId}:assistant`
        setStreamingTurnId(turnId)
        let streamedContent = ""
        let streamedSources: ChatMessageSourceRef[] = []
        let streamedActions: ChatAction[] = []
        setMessages((prev) => [
          ...prev,
          { id: assistantId, role: "assistant", content: "", timestamp: new Date(), metadata: { turnId } },
        ])

        const handlers = {
          turnId,
          ...(retry && { retryOfTurnId: retry.turnId }),
          ...(outputRequest && { outputRequest }),
          onDelta: (delta: string) => {
            if (!isCurrentSubmission()) return
            streamedContent += delta
            if (streamFrame !== undefined) return
            streamFrame = requestAnimationFrame(() => {
              streamFrame = undefined
              if (!active.current) return
              const content = streamedContent
              setMessages((prev) => prev.map((message) =>
                message.id === assistantId ? { ...message, content } : message,
              ))
            })
          },
          onSources: (sources: ChatMessageSourceRef[]) => {
            if (!isCurrentSubmission()) return
            streamedSources = sources
          },
          onActions: (actions: ChatAction[]) => {
            if (!isCurrentSubmission()) return
            streamedActions = actions
          },
        }
        const reply = submittedFiles.length
          ? await onStreamMessage(userMessage.content, handlers, submittedFiles)
          : await onStreamMessage(userMessage.content, handlers)
        finishDraft(reply)
        if (!isCurrentSubmission()) return
        if (reply.stopped) {
          if (active.current) {
            setMessages((prev) => prev.map((message) =>
              message.id === assistantId ? { ...message, content: streamedContent, stopped: true } : message,
            ))
          }
          return
        }
        setEarlierContextUnavailable(Boolean(reply.earlierContextUnavailable))
        const t1 = typeof performance !== "undefined" ? performance.now() : Date.now()
        assistantMessage = {
          id: assistantId,
          role: "assistant",
          content: reply.content,
          timestamp: new Date(),
          sources: reply.sources && reply.sources.length > 0
            ? reply.sources
            : streamedSources.length > 0 ? streamedSources : undefined,
          actions: reply.actions && reply.actions.length > 0
            ? reply.actions
            : streamedActions.length > 0 ? streamedActions : undefined,
          guides: reply.guides,
          recoveryPath: reply.recoveryPath,
          contextRecovery: reply.contextRecovery,
          importTasks: reply.importTasks,
          importTaskIds: reply.importTaskIds,
          metadata: {
            duration: Math.round(t1 - t0),
            turnId,
            runId: reply.runId,
            outputRequest,
            outputUnavailable: reply.outputUnavailable || reply.stopped || reply.attachmentsConsumed === false,
            companyId: context?.companyId,
          },
        }
        setMessages((prev) => prev.map((message) => (message.id === assistantId ? assistantMessage : message)))
        return
      } else if (dispatch) {
        const sendArgs: Parameters<NonNullable<typeof onSendMessage>> = [userMessage.content]
        if (conversationKey || submittedFiles.length || retry || outputRequest) sendArgs.push(turnId)
        if (submittedFiles.length || retry || outputRequest) sendArgs.push(submittedFiles)
        if (retry || outputRequest) sendArgs.push(retry?.turnId)
        if (outputRequest) sendArgs.push(outputRequest)
        const reply = await dispatch(...sendArgs)
        finishDraft(reply)
        if (!isCurrentSubmission()) return
        setEarlierContextUnavailable(Boolean(reply.earlierContextUnavailable))
        const t1 = typeof performance !== "undefined" ? performance.now() : Date.now()
        assistantMessage = {
          id: `${turnId}:assistant`,
          role: "assistant",
          content: reply.content,
          timestamp: new Date(),
          sources: reply.sources && reply.sources.length > 0 ? reply.sources : undefined,
          actions: reply.actions && reply.actions.length > 0 ? reply.actions : undefined,
          guides: reply.guides,
          recoveryPath: reply.recoveryPath,
          contextRecovery: reply.contextRecovery,
          importTasks: reply.importTasks,
          importTaskIds: reply.importTaskIds,
          metadata: {
            duration: Math.round(t1 - t0),
            turnId,
            runId: reply.runId,
            outputRequest,
            outputUnavailable: reply.outputUnavailable || reply.stopped || reply.attachmentsConsumed === false,
            companyId: context?.companyId,
          },
        }
      } else {
        assistantMessage = {
          id: `${turnId}:assistant`,
          role: "assistant",
          content: t("aiChat.turn.notConfigured"),
          timestamp: new Date(),
        }
      }

      if (!isCurrentSubmission()) return
      setMessages((prev) => [...prev, assistantMessage])
    } catch (err) {
      if (!retry && (active.current || hasExternalDraft)) setInput((current) => current === "" ? submittedInput : current)
      if (!isCurrentSubmission()) return
      const msg = err instanceof Error ? err.message : String(err)
      setSendError(msg)
      setMessages((prev) => [...prev.filter(message => message.metadata?.turnId !== turnId), {
        id: `${turnId}:error`,
        role: "assistant",
        content: msg,
        timestamp: new Date(),
        metadata: { turnId, outputUnavailable: true },
      }])
    } finally {
      if (streamFrame !== undefined) cancelAnimationFrame(streamFrame)
      if (isCurrentSubmission()) {
        setIsLoading(false)
        setStreamingTurnId(null)
        setStopping(false)
      }
      if (sendAttempt.current === attempt) sendAttempt.current = null
    }
  }
}

export function useChatDraftHandlers({
  config,
  active,
  setMessages,
}: {
  config?: Partial<AIChatConfig>
  active: MutableRefObject<boolean>
  setMessages: Dispatch<SetStateAction<LocalChatMessage[]>>
}) {
  const patchDraftInMessages = useCallback(
    (draftId: number, patch: Partial<ChatActionDraftPayload>) => {
      setMessages((prev) =>
        prev.map((message) => {
          if (!message.actions?.length) return message
          return {
            ...message,
            actions: message.actions.map((action) => {
              if (action.type !== "draft" || action.draft?.draftId !== draftId) return action
              return { ...action, draft: { ...action.draft, ...patch } }
            }),
          }
        }),
      )
    },
    [setMessages],
  )

  const handleApproveDraft = useCallback(
    async (draft: ChatActionDraftPayload) => {
      if (!config?.onApproveActionDraft) return
      const observed = await config.onApproveActionDraft(draft)
      if (observed) patchDraftInMessages(draft.draftId, observed)
      return observed
    },
    [config, patchDraftInMessages],
  )

  const handleRejectDraft = useCallback(
    async (draft: ChatActionDraftPayload, reason?: string) => {
      if (!config?.onRejectActionDraft) return
      const observed = await config.onRejectActionDraft(draft, reason)
      if (observed) patchDraftInMessages(draft.draftId, observed)
      return observed
    },
    [config, patchDraftInMessages],
  )

  const handleUpdateDraft = useCallback(
    async (draft: ChatActionDraftPayload) => {
      if (!config?.onUpdateActionDraft) return
      const observed = await config.onUpdateActionDraft(draft)
      if (observed) patchDraftInMessages(draft.draftId, observed)
      return observed
    },
    [config, patchDraftInMessages],
  )

  const handleRefreshDraft = useCallback(async (draft: ChatActionDraftPayload) => {
    if (!config?.onRefreshActionDraft) throw new Error("Draft readback is unavailable")
    const observed = await config.onRefreshActionDraft(draft)
    if (active.current) patchDraftInMessages(draft.draftId, observed)
    return observed
  }, [active, config, patchDraftInMessages])

  return { handleApproveDraft, handleRejectDraft, handleUpdateDraft, handleRefreshDraft }
}
