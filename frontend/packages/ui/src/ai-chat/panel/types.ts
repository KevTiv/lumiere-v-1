"use client"

import type { DragEvent, ReactNode, SetStateAction } from "react"
import type {
  AIChatConfig,
  ChatAction,
  ChatContext,
  ChatMessage,
  ChatMessageSourceRef,
  ChatSkill,
  ChatSkillTurn,
} from "@/lib/ai-chat-types"
import { aiChatCategoryPillClass } from "@/lib/theme-colors"
import type { ChatOutputRequest } from "../../lib/chat-outputs"
import type { ChatImportTaskStatus } from "../../lib/import-task-status"
import type { GuideReference } from "../../lib/assistant-guide-types"
import type { ChatImportInitialMode } from "../../lib/chat-import-files"

export interface ChatReply {
  content: string
  attachmentsConsumed?: boolean
  outputRequest?: ChatOutputRequest
  outputUnavailable?: boolean
  stopped?: boolean
  recoveryPath?: ChatMessage["recoveryPath"]
  contextRecovery?: ChatMessage["contextRecovery"]
  runId?: number
  sources?: ChatMessageSourceRef[]
  actions?: ChatAction[]
  guides?: GuideReference[]
  importTasks?: ChatImportTaskStatus[]
  importTaskIds?: string[]
  earlierContextUnavailable?: boolean
}

export type LocalChatMessage = ChatMessage & { stopped?: boolean }

export type ChatTurnProjection = {
  id: string
  userText: string
  content: string
  timestamp: Date
} & ({ settled: false } | { settled: true; reply: ChatReply } | { settled: true; error: string })

export function projectedMessages(turn: ChatTurnProjection, companyId?: number): LocalChatMessage[] {
  const { id, userText, timestamp } = turn
  const reply = turn.settled && "reply" in turn ? turn.reply : undefined
  const final = reply && !reply.stopped ? reply : undefined
  const error = turn.settled && "error" in turn ? turn.error : undefined
  return [
    { id: `${id}:user`, role: "user", content: userText, timestamp, metadata: { turnId: id } },
    {
      id: `${id}:assistant`,
      role: "assistant",
      content: error ?? final?.content ?? turn.content,
      timestamp,
      sources: final?.sources,
      actions: final?.actions,
      guides: final?.guides,
      recoveryPath: final?.recoveryPath,
      contextRecovery: final?.contextRecovery,
      importTasks: final?.importTasks,
      importTaskIds: final?.importTaskIds,
      stopped: reply?.stopped,
      metadata: {
        companyId,
        turnId: id,
        runId: final?.runId,
        outputRequest: final?.outputRequest,
        outputUnavailable: !final || final.outputUnavailable,
      },
    },
  ]
}

export type AIChatHistory = {
  open: boolean
  onToggle: () => void
  onNewChat?: () => void
  content: ReactNode
  title?: string
  actions?: ReactNode
  archived?: boolean
  unavailable?: boolean
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  onLoadOlder?: () => Promise<unknown>
  onLatest?: () => Promise<unknown>
  loadingOlder?: boolean
  anchorMessageId?: string
}

export interface AIChatPanelProps {
  open: boolean
  onClose: () => void
  /** Side chat shares the same mounted conversation as the full workspace. */
  docked?: boolean
  onDockToggle?: () => void
  /** A stable shell mount for the dock and its narrow dialog presentation. */
  workspaceHost?: HTMLElement | null
  /** Guide dialogs use the panel's focus stack when the panel itself is modal. */
  overlayContent?: ReactNode
  contextOptions?: readonly { value: string; label: string; group: string }[]
  selectedContext?: string
  onContextChange?: (value: string) => void
  onClearSelection?: () => void
  /** An explicit selection is checked again for company and model policy by the gateway. */
  agentOptions?: readonly { value: string; label: string }[]
  selectedAgent?: string
  onAgentChange?: (value: string) => void
  config?: Partial<AIChatConfig>
  context?: ChatContext
  initialMessages?: ChatMessage[]
  history?: AIChatHistory
  conversationKey?: string
  draft?: { value: string; onChange: (value: SetStateAction<string>) => void }
  sendPending?: boolean
  turnProjection?: ChatTurnProjection
  onStopReply?: () => void
  turnProgress?: "answering" | "preparing_draft" | "saving_reply"
  canOpenSkillSetup?: boolean
  renderMessageActions?: (message: ChatMessage) => ReactNode
  renderCitation?: (source: ChatMessageSourceRef) => ReactNode
  composerContext?: ReactNode
  onPrepareWorkflow?: (draft: string) => void
  allowOutputRequests?: boolean
  /** A user-requested question is appended once without replacing unsent work or sending it. */
  composerRequest?: { id: string; text: string } | null
  onComposerRequestApplied?: (id: string) => void
  /** Error help opens above an existing editor without closing or weakening that editor's modal. */
  modal?: boolean
  /** History persistence is separate from obtaining an answer or executing an action. */
  historySaveFailed?: boolean
  /** When set, user messages are answered via this hook (e.g. BFF → ai-gateway RAG). */
  onSendMessage?: (userText: string, turnId?: string, files?: readonly File[], retryOfTurnId?: string, outputRequest?: ChatOutputRequest) => Promise<ChatReply>
  /** Only a host with a governed adapter may offer this executable skill. */
  lowStock?: {
    unavailableReason?: string
    run: (turn: ChatSkillTurn, turnId: string) => Promise<ChatReply>
  }
  /** Opt in only when the host sends text-file contents to the answer route. */
  enableChatAttachments?: boolean
  /** File intake can use an explicit draft instruction without sending or replacing it. */
  onImportFiles?: (files: File[], initialMode?: ChatImportInitialMode) => Promise<void>
  onOpenSavedImports?: () => void
  /** Server-backed task cards are owned by the host, separately from text replies. */
  importTaskContent?: ReactNode
  renderImportTask?: (taskId: string) => ReactNode
  importCompanyLabel?: string
  importFileNames?: readonly string[]
  importFocusedFileNames?: readonly string[]
  onClearImportFocus?: () => void
  showWorkbench?: boolean
  /** The host can include actor and organization when the panel is not remounted on scope changes. */
  importScopeKey?: string
  onStreamMessage?: (
    userText: string,
    handlers: {
      onDelta: (delta: string) => void
      turnId: string
      retryOfTurnId?: string
      outputRequest?: ChatOutputRequest
      onSources: (sources: ChatMessageSourceRef[]) => void
      onActions?: (actions: ChatAction[]) => void
    },
    files?: readonly File[],
  ) => Promise<ChatReply>
}

export const categoryColors: Record<string, string> = aiChatCategoryPillClass

export function selectionSummaryFromContext(context?: ChatContext): string | null {
  const selected = context?.selectedData
  if (!selected || typeof selected !== "object" || Array.isArray(selected)) return null
  const record = selected as {
    entityType?: unknown
    entityId?: unknown
    selectionSummary?: unknown
  }
  const summary =
    typeof record.selectionSummary === "string" && record.selectionSummary.trim()
      ? record.selectionSummary.trim()
      : null
  const entityType =
    typeof record.entityType === "string" && record.entityType.trim()
      ? record.entityType.trim()
      : null
  const entityId =
    record.entityId != null && String(record.entityId).trim() !== ""
      ? String(record.entityId).trim()
      : null

  if (entityType && entityId) {
    const prefix = `${entityType} #${entityId}`
    if (summary && !summary.startsWith(prefix)) {
      return `${prefix} · ${summary}`
    }
    return summary ?? prefix
  }

  return summary
}

export function buildBuiltInChatSkills(t: (key: string) => string): ChatSkill[] {
  return [
    {
      id: "draft",
      label: t("aiChat.quickActions.createDraft"),
      icon: "plus-circle",
      description: t("aiChat.deck.draftDescription"),
      keywords: ["create", "new", "draft"],
      prompt: t("aiChat.quickActions.createDraftPrompt"),
    },
    {
      id: "find",
      label: t("aiChat.quickActions.findRecords"),
      icon: "search",
      description: t("aiChat.deck.findDescription"),
      keywords: ["find", "search", "records"],
      prompt: t("aiChat.quickActions.findRecordsPrompt"),
    },
    {
      id: "report",
      label: t("aiChat.quickActions.generateReport"),
      icon: "file-text",
      description: t("aiChat.deck.reportDescription"),
      keywords: ["report", "analysis", "summary"],
      prompt: t("aiChat.quickActions.reportPrompt"),
    },
    {
      id: "explain",
      label: t("aiChat.quickActions.explainPage"),
      icon: "help-circle",
      description: t("aiChat.deck.explainDescription"),
      keywords: ["explain", "help", "guide"],
      prompt: t("aiChat.quickActions.explainPagePrompt"),
    },
  ]
}

export function isFileDrag(event: DragEvent) {
  return Array.from(event.dataTransfer.types).includes("Files") || event.dataTransfer.files.length > 0
}
