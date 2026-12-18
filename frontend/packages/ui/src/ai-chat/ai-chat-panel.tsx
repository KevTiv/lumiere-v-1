"use client"

import { Fragment, useState, useRef, useEffect, useCallback, useId, type SetStateAction } from "react"
import { cn } from "@/lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"
import { Button } from "@/components/ui/button"
import { Input } from "../components/input"
import { Textarea } from "@/components/ui/textarea"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Badge } from "@/components/ui/badge"
import {
  X,
  Send,
  Sparkles,
  Copy,
  Check,
  Loader2,
  TrendingUp,
  Package,
  Users,
  FileText,
  PlusCircle,
  Edit,
  Trash,
  Download,
  Layout,
  CheckSquare,
  User,
  HelpCircle,
  BookOpen,
  AtSign,
  Command,
  PanelRight,
  PanelRightClose,
  Files,
  Layers3,
  SlidersHorizontal,
  Search,
  History,
  SquarePen,
  ArrowDown,
  Building2,
  ChevronRight,
  Paperclip,
  Square,
} from "lucide-react"
import type { ChatMessage, AtCommand, AIChatConfig, ChatMessageSourceRef, ChatContext, ChatAction, ChatActionDraftPayload, ChatSkill, ChatSkillTurn } from "@/lib/ai-chat-types"
import { defaultAtCommands } from "@/lib/ai-chat-types"
import { AiActionDraftCard } from "./ai-action-draft-card"
import { AiNativeActionCard, type NativeActionPresentation } from "./ai-native-action-card"
import { Dialog, DialogTitle } from "../components/dialog"
import { ErpModalBody, ErpModalContent } from "../components/erp-modal"
import { FileIdentity } from "../components/file-identity"
import { FileUploadField } from "../components/file-upload-field"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../components/popover"
import { OutputCards, OutputSelector } from "./chat-output-controls"
import { chatOutputs, type ChatOutputFormat, type ChatOutputRequest } from "../lib/chat-outputs"
import { ImportTaskStatusCard } from "./import-task-status-card"
import type { ChatImportTaskStatus } from "../lib/import-task-status"
import { safeGuideHref } from "../lib/assistant-guide-types"
import type { GuideReference, OpenGuideRequest } from "../lib/assistant-guide-types"
import { aiChatCategoryPillClass } from "@/lib/theme-colors"
import { useTranslation } from "@lumiere/i18n"
import { followUpAnchorLabels } from "../lib/follow-up-anchors"
import { chatImportInstructionMode, validateChatImportFiles, type ChatImportInitialMode } from "../lib/chat-import-files"
import { assistantStarterIds, assistantStarters } from "./assistant-starters"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel } from "../components/select"
import { ActionSkillList, SelectedSkills } from "./action-skill-list"
import { ComposerAddMenu } from "./composer-add-menu"
import { isLowStockChoice, selectionUnavailable, stockThreshold, useChatSkillDraft, usePersonalInstructions, type ComposerSkill } from "./use-chat-skills"
import { matchingChatSkills, slashSkillToken } from "../lib/chat-skill-search"
import { WorkspaceToolSurface } from "../pages/workspace-tool-surface"
import { CHAT_FILE_ACCEPT, CHAT_FILE_LIMIT, isChatAttachmentFile } from "@lumiere/erp-shared/ai-chat-attachments"
import { ChatAnswerMarkdown } from "./chat-answer-markdown"

interface ChatReply {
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

type LocalChatMessage = ChatMessage & { stopped?: boolean }

export type ChatTurnProjection = {
  id: string
  userText: string
  content: string
  timestamp: Date
} & ({ settled: false } | { settled: true; reply: ChatReply } | { settled: true; error: string })

function projectedMessages(turn: ChatTurnProjection, companyId?: number): LocalChatMessage[] {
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
      metadata: { companyId, turnId: id, runId: final?.runId, outputRequest: final?.outputRequest, outputUnavailable: !final || final.outputUnavailable },
    },
  ]
}

export type AIChatHistory = {
  open: boolean
  onToggle: () => void
  onNewChat?: () => void
  content: React.ReactNode
  title?: string
  actions?: React.ReactNode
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

interface AIChatPanelProps {
  open: boolean
  onClose: () => void
  /** Side chat shares the same mounted conversation as the full workspace. */
  docked?: boolean
  onDockToggle?: () => void
  /** A stable shell mount for the dock and its narrow dialog presentation. */
  workspaceHost?: HTMLElement | null
  /** Guide dialogs use the panel's focus stack when the panel itself is modal. */
  overlayContent?: React.ReactNode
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
  renderMessageActions?: (message: ChatMessage) => React.ReactNode
  renderCitation?: (source: ChatMessageSourceRef) => React.ReactNode
  composerContext?: React.ReactNode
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
  importTaskContent?: React.ReactNode
  renderImportTask?: (taskId: string) => React.ReactNode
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

const iconMap: Record<string, React.ReactNode> = {
  "trending-up": <TrendingUp className="h-4 w-4" />,
  "package": <Package className="h-4 w-4" />,
  "users": <Users className="h-4 w-4" />,
  "file-text": <FileText className="h-4 w-4" />,
  "plus-circle": <PlusCircle className="h-4 w-4" />,
  "edit": <Edit className="h-4 w-4" />,
  "trash": <Trash className="h-4 w-4" />,
  "download": <Download className="h-4 w-4" />,
  "layout": <Layout className="h-4 w-4" />,
  "check-square": <CheckSquare className="h-4 w-4" />,
  "user": <User className="h-4 w-4" />,
  "help-circle": <HelpCircle className="h-4 w-4" />,
  "book-open": <BookOpen className="h-4 w-4" />,
  "search": <Search className="h-4 w-4" />,
}

const categoryColors: Record<string, string> = aiChatCategoryPillClass

function selectionSummaryFromContext(context?: ChatContext): string | null {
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

export function AIChatPanel(props: AIChatPanelProps) {
  const scope = props.config?.actionDraftScopeKey || props.importScopeKey
  return <ScopedChatPanel key={JSON.stringify([scope, props.context?.companyId, props.context?.currentUser])} {...props} />
}

function ScopedChatPanel(props: AIChatPanelProps) {
  const skillDraft = useChatSkillDraft(props.conversationKey ?? "")
  const personal = usePersonalInstructions(props.config?.actionDraftScopeKey)
  return <AIChatConversation key={props.conversationKey} {...props} skillDraft={skillDraft} personal={personal} />
}

function AIChatConversation({
  open,
  onClose,
  docked: requestedDocked = false,
  onDockToggle,
  workspaceHost,
  overlayContent,
  contextOptions,
  selectedContext,
  onContextChange,
  onClearSelection,
  agentOptions,
  selectedAgent,
  onAgentChange,
  config,
  context,
  initialMessages,
  history,
  conversationKey,
  draft,
  sendPending,
  turnProjection,
  onStopReply,
  turnProgress,
  canOpenSkillSetup = false,
  renderMessageActions,
  renderCitation,
  composerContext,
  onPrepareWorkflow,
  allowOutputRequests = true,
  composerRequest,
  onComposerRequestApplied,
  modal = false,
  historySaveFailed,
  onSendMessage,
  lowStock,
  enableChatAttachments = false,
  onImportFiles,
  onOpenSavedImports,
  importTaskContent,
  renderImportTask,
  importCompanyLabel,
  importFileNames,
  importFocusedFileNames,
  onClearImportFocus,
  showWorkbench,
  importScopeKey,
  onStreamMessage,
  skillDraft,
  personal,
}: AIChatPanelProps & {
  skillDraft: ReturnType<typeof useChatSkillDraft>
  personal: ReturnType<typeof usePersonalInstructions>
}) {
  const { t } = useTranslation()
  const [dismissedAnchorMessages, setDismissedAnchorMessages] = useState<ReadonlySet<string>>(() => new Set())
  const docked = requestedDocked && !modal
  const managedPlacement = workspaceHost !== undefined && !modal
  const [localMessages, setMessages] = useState<LocalChatMessage[]>([])
  const [nativePresentation, setNativePresentation] = useState(() => new Map<string, NativeActionPresentation>())
  const [localInput, setLocalInput] = useState("")
  const input = draft?.value ?? localInput
  const setInput = draft?.onChange ?? setLocalInput
  const readOnly = history?.archived || history?.unavailable
  const messages: LocalChatMessage[] = []
  const knownTurns = new Set<string>()
  if (!history?.unavailable) {
    const addMessage = (message: LocalChatMessage) => {
      const turnId = message.metadata?.turnId
      if (turnId) {
        const key = `${turnId}:${message.role}`
        if (knownTurns.has(key)) return
        knownTurns.add(key)
      }
      messages.push(message)
    }
    initialMessages?.forEach(addMessage)
    localMessages.forEach(addMessage)
    if (turnProjection) projectedMessages(turnProjection, context?.companyId).forEach(addMessage)
  }
  const [earlierContextUnavailable, setEarlierContextUnavailable] = useState(false)
  const [openTools, setOpenTools] = useState<"files" | "skills" | null>(null)
  const [contextVisible, setContextVisible] = useState(true)
  const contextId = useId()
  const skillsId = useId()
  const filesId = useId()
  const attachmentHeadingId = useId()
  const importHeadingId = useId()
  const importFilesRef = useRef<HTMLElement>(null)
  const [composerCaret, setComposerCaret] = useState(0)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [skillQuery, setSkillQuery] = useState("")
  const [pickingReference, setPickingReference] = useState(false)
  const attachmentRef = useRef<HTMLElement>(null)
  const skillsRef = useRef<HTMLDivElement>(null)
  const [activeSkillId, setActiveSkillId] = useState("draft")
  const pendingCaret = useRef<number | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const sendAttempt = useRef<object | null>(null)
  const [streamingTurnId, setStreamingTurnId] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [outputFormat, setOutputFormat] = useState<ChatOutputFormat>("answer")
  const [guideError, setGuideError] = useState<string | null>(null)
  const fileImportEnabled = config?.enableFileUpload === true && onImportFiles != null && !readOnly
  const fileScope = JSON.stringify([importScopeKey, context?.currentUser, context?.companyId, fileImportEnabled, enableChatAttachments])
  const currentFileScope = useRef(fileScope)
  currentFileScope.current = fileScope
  const [fileImport, setFileImport] = useState<{ scope: string; busy: boolean; error?: string }>({ scope: fileScope, busy: false })
  const fileImportAttempt = useRef<{ scope: string; token: object } | null>(null)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const fileDragDepth = useRef(0)
  const fileImportBusy = fileImport.scope === fileScope && fileImport.busy
  const fileImportError = fileImport.scope === fileScope ? fileImport.error : undefined
  const [attachmentDraft, setAttachmentDraft] = useState<{ scope: string; files: File[] }>({ scope: fileScope, files: [] })
  const attachmentFiles = attachmentDraft.scope === fileScope && enableChatAttachments ? attachmentDraft.files : []
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  useEffect(() => {
    fileDragDepth.current = 0
    fileImportAttempt.current = null
    setDraggingFiles(false)
    setFileImport({ scope: fileScope, busy: false })
    setAttachmentDraft({ scope: fileScope, files: [] })
    setAttachmentError(null)
    sendAttempt.current = null
    setIsLoading(false)
  }, [fileScope, enableChatAttachments])
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const [showCommands, setShowCommands] = useState(false)
  const [commandFilter, setCommandFilter] = useState("")
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [citeStatus, setCiteStatus] = useState<Record<string, "pending" | "done" | "error">>({})
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const lastComposerRequest = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLElement>(null)
  const historyToggleRef = useRef<HTMLButtonElement>(null)
  const historyId = useId()
  const lastHistoryOpen = useRef(false)
  const scrollSnapshot = useRef<{ height: number; top: number } | null>(null)
  const atBottom = useRef(true)
  const lastAnchor = useRef<string | null>(null)
  const previousConversationFocus = useRef<string | undefined>(undefined)

  const commands = config?.commands || defaultAtCommands
  const selectionSummary = selectionSummaryFromContext(context)
  const builtInSkills: ChatSkill[] = [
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
  const catalog = new Map<string, ComposerSkill>()
  for (const skill of [...builtInSkills, ...(config?.skills ?? [])]) {
    if (skill.id !== "low_stock" && !skill.id.startsWith("personal:")) catalog.set(skill.id, skill)
  }
  if (lowStock) {
    catalog.set("low_stock", {
      id: "low_stock",
      icon: "package",
      label: t("aiChat.deck.stock"),
      description: t("aiChat.deck.stockDescription"),
      keywords: ["inventory", "stock", "threshold"],
      threshold: "",
      unavailableReason: lowStock.unavailableReason,
    })
  }
  for (const item of personal.items) catalog.set(item.id, { ...item, icon: "user" })
  const skills = Array.from(catalog.values())
  const selectedSkills = skillDraft.selected
  const unavailable = selectionUnavailable(selectedSkills, catalog)
  const stock = selectedSkills.find(isLowStockChoice)
  const canRequestOutput = Boolean(!stock && allowOutputRequests && config?.onOpenGuide && context?.companyId && !selectedAgent?.startsWith("local:") && (onStreamMessage || onSendMessage))
  useEffect(() => { setOutputFormat("answer") }, [conversationKey, context?.companyId, canRequestOutput])
  const threshold = stock && stockThreshold(stock.threshold)
  const incompatible = stock && (selectedSkills.length !== 1 || Boolean(input.trim()) || attachmentFiles.length > 0)
  const blocked = unavailable || Boolean(incompatible) || (stock != null && threshold === undefined)
  const slashSignature = `${input}:${composerCaret}`
  const slash = dismissedSlash === slashSignature ? null : slashSkillToken(input, composerCaret)
  const showSkills = openTools === "skills" || slash !== null
  const showFiles = openTools === "files" && slash === null
  useEffect(() => {
    if (showFiles && (fileImportBusy || fileImportError)) {
      importFilesRef.current?.querySelector('[role="status"], [role="alert"]')?.scrollIntoView?.({ block: "nearest" })
    }
  }, [showFiles, fileImportBusy, fileImportError])
  const activeContext = contextOptions?.find(option => option.value === selectedContext) ?? contextOptions?.[0]
  const moduleLabel = activeContext?.value === "current"
    ? context?.activeView ?? activeContext.label
    : activeContext?.label ?? context?.activeView ?? context?.module
  const activeViewLabel = context?.activeTab?.replaceAll(/[-_]/g, " ")
  const focusedFileNames = importFocusedFileNames?.length ? importFocusedFileNames : undefined
  const pending = isLoading || Boolean(sendPending || turnProjection?.settled === false)
  const canStopReply = pending && Boolean(onStopReply)
  const showContext = !docked && !modal && !history?.open && contextVisible
  const filter = slash?.query ?? skillQuery.trim()
  const matchingSkills = filter ? matchingChatSkills(skills, filter) : skills
  const focusedSkillId = matchingSkills.some(skill => skill.id === activeSkillId) ? activeSkillId : matchingSkills[0]?.id

  const removeSkill = (id: string) => {
    skillDraft.replace(selectedSkills.filter(value => value.id !== id))
    inputRef.current?.focus()
  }

  const toggleSkill = (id: string) => {
    const skill = catalog.get(id)
    if (!skill || skill.unavailableReason || pending) return
    if (selectedSkills.some(value => value.id === id)) removeSkill(id)
    else skillDraft.replace([...selectedSkills, skill])
    setActiveSkillId(id)
    setSkillQuery("")
    if (slash) {
      setOpenTools("skills")
      pendingCaret.current = slash.start
      setComposerCaret(slash.start)
      setInput(input.slice(0, slash.start) + input.slice(slash.end))
    }
    inputRef.current?.focus()
  }

  useEffect(() => {
    if (pendingCaret.current === null) return
    inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  }, [input])

  const openTool = (tool: "skills" | "attach" | "import" | null) => {
    if (slash) setDismissedSlash(slashSignature)
    setSkillQuery("")
    setShowCommands(false)
    setOpenTools(tool === "skills" || !tool ? tool : "files")
    requestAnimationFrame(() => {
      if (tool === "skills") skillsRef.current?.querySelector("input")?.focus()
      else if (tool) (tool === "attach" ? attachmentRef : importFilesRef).current?.querySelector("button")?.focus()
      else inputRef.current?.focus()
    })
  }

  const handleImportFiles = async (files: File[]) => {
    if (files.length === 0 || fileImportAttempt.current?.scope === fileScope) return
    if (!fileImportEnabled || !onImportFiles) {
      setFileImport({ scope: fileScope, busy: false, error: t("aiChat.import.unavailable", { defaultValue: "File import is unavailable in this workspace." }) })
      return
    }
    const problem = validateChatImportFiles(files)
    if (problem) {
      const defaults = {
        tooManyFiles: "Choose up to 20 files at a time.",
        unsupportedFile: "{{fileName}} is not a CSV or XLSX file.",
        emptyFile: "{{fileName}} is empty. Choose a file containing data.",
        fileTooLarge: "{{fileName}} exceeds the 5 MB file limit.",
        totalTooLarge: "The selected files exceed the 20 MB total limit.",
      }
      setFileImport({ scope: fileScope, busy: false, error: t(`aiChat.import.${problem.code}`, { defaultValue: defaults[problem.code], fileName: "fileName" in problem ? problem.fileName : undefined }) })
      return
    }
    const attempt = { scope: fileScope, token: {} }
    fileImportAttempt.current = attempt
    setFileImport({ scope: fileScope, busy: true })
    const isCurrent = () => active.current && currentFileScope.current === fileScope && fileImportAttempt.current === attempt
    try {
      const initialMode = chatImportInstructionMode(input)
      if (initialMode) await onImportFiles(files, initialMode)
      else await onImportFiles(files)
      if (isCurrent()) setFileImport({ scope: fileScope, busy: false })
    } catch (error) {
      if (isCurrent()) setFileImport({ scope: fileScope, busy: false, error: error instanceof Error ? error.message : t("aiChat.import.failed", { defaultValue: "Import preparation could not be started. Check the saved task before trying again." }) })
    } finally {
      if (fileImportAttempt.current === attempt) fileImportAttempt.current = null
    }
  }

  const isFileDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files") || event.dataTransfer.files.length > 0

  useEffect(() => {
    if (readOnly || !composerRequest || composerRequest.id === lastComposerRequest.current) return
    lastComposerRequest.current = composerRequest.id
    onComposerRequestApplied?.(composerRequest.id)
    setInput((current) => current.trim() ? `${current}\n\n${composerRequest.text}` : composerRequest.text)
    inputRef.current?.focus()
  }, [composerRequest, onComposerRequestApplied, readOnly, setInput])

  const filteredCommands = commands.filter(
    (cmd) =>
      cmd.name.toLowerCase().includes(commandFilter.toLowerCase()) ||
      cmd.description.toLowerCase().includes(commandFilter.toLowerCase()) ||
      cmd.keywords.some((k) => k.toLowerCase().includes(commandFilter.toLowerCase()))
  )

  const groupedCommands = filteredCommands.reduce((acc, cmd) => {
    if (!acc[cmd.category]) acc[cmd.category] = []
    acc[cmd.category].push(cmd)
    return acc
  }, {} as Record<string, AtCommand[]>)

  const historyOpen = Boolean(history?.open && !modal)
  useEffect(() => {
    if (open && historyOpen && !lastHistoryOpen.current) {
      historyRef.current?.querySelector<HTMLElement>("[data-assistant-history-search]")?.focus()
    } else if (!historyOpen && lastHistoryOpen.current) {
      historyToggleRef.current?.focus()
    }
    lastHistoryOpen.current = open && historyOpen
  }, [open, historyOpen])

  useEffect(() => {
    if (open && !historyOpen && !history?.anchorMessageId && !readOnly && conversationKey && previousConversationFocus.current !== conversationKey) {
      inputRef.current?.focus()
      previousConversationFocus.current = conversationKey
    }
  }, [open, historyOpen, history?.anchorMessageId, readOnly, conversationKey])

  useEffect(() => {
    const viewport = scrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!viewport) return
    const id = history?.anchorMessageId
    const anchor = id
      ? Array.from(viewport.querySelectorAll<HTMLElement>("[data-chat-message-id]")).find(
        message => message.dataset.chatMessageId === id,
      )
      : null
    if (!id && lastAnchor.current) {
      lastAnchor.current = null
      atBottom.current = true
    }
    if (anchor && lastAnchor.current !== id) {
      // A linked message can load before the transcript. Position it once the page has settled.
      if (history?.loading) return
      atBottom.current = false
      lastAnchor.current = id ?? null
      anchor.scrollIntoView({ block: "center" })
      anchor.focus({ preventScroll: true })
    } else if (scrollSnapshot.current) {
      const { height, top } = scrollSnapshot.current
      viewport.scrollTop = top + viewport.scrollHeight - height
      scrollSnapshot.current = null
    } else {
      if (atBottom.current) viewport.scrollTop = viewport.scrollHeight
    }
  }, [open, historyOpen, history?.anchorMessageId, history?.loading, initialMessages, localMessages, turnProjection])

  const loadOlder = async () => {
    const viewport = scrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (viewport) scrollSnapshot.current = { height: viewport.scrollHeight, top: viewport.scrollTop }
    try { await history?.onLoadOlder?.() }
    catch { scrollSnapshot.current = null }
  }

  const jumpToLatest = () => {
    const viewport = scrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!viewport) return
    scrollSnapshot.current = null
    atBottom.current = true
    viewport.scrollTop = viewport.scrollHeight
    setShowJumpToLatest(false)
    inputRef.current?.focus({ preventScroll: true })
  }

  // The shell surface handles focus on open and preserves it during responsive changes.
  useEffect(() => {
    if (open && !managedPlacement) inputRef.current?.focus()
  }, [open, docked, managedPlacement])

  // Handle @ command detection
  useEffect(() => {
    setPickingReference(false)
    const atIndex = input.lastIndexOf("@")
    if (atIndex !== -1 && atIndex === input.length - 1) {
      setShowCommands(true)
      setCommandFilter("")
      setSelectedCommandIndex(0)
    } else if (atIndex !== -1) {
      const afterAt = input.slice(atIndex + 1)
      if (!afterAt.includes(" ")) {
        setShowCommands(true)
        setCommandFilter(afterAt)
        setSelectedCommandIndex(0)
      } else {
        setShowCommands(false)
      }
    } else {
      setShowCommands(false)
    }
  }, [input])

  const insertCommand = useCallback((cmd: AtCommand) => {
    const atIndex = input.lastIndexOf("@")
    const prefix = pickingReference ? input + (/\S$/.test(input) ? " " : "") : input.slice(0, atIndex)
    const newInput = prefix + `@${cmd.name} `
    setInput(newInput)
    setShowCommands(false)
    inputRef.current?.focus()
  }, [input, pickingReference, setInput])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (slash) {
      if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(e.key)) {
        if (!matchingSkills.length) return
        e.preventDefault()
        const direction = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1
        const index = matchingSkills.findIndex(skill => skill.id === focusedSkillId)
        setActiveSkillId(matchingSkills[(index + direction + matchingSkills.length) % matchingSkills.length]!.id)
      } else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
        e.preventDefault()
        if (focusedSkillId) toggleSkill(focusedSkillId)
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        if (focusedSkillId) setActiveSkillId(focusedSkillId)
        setDismissedSlash(slashSignature)
      }
      return
    }
    if (showCommands && filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        setSelectedCommandIndex((prev) =>
          prev < filteredCommands.length - 1 ? prev + 1 : 0
        )
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        setSelectedCommandIndex((prev) =>
          prev > 0 ? prev - 1 : filteredCommands.length - 1
        )
      } else if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault()
        insertCommand(filteredCommands[selectedCommandIndex])
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setShowCommands(false)
      }
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleSend = async (retry?: { turnId: string; question: string }) => {
    const submittedInput = retry?.question ?? input
    const hasContent = Boolean(submittedInput.trim()) || (!retry && selectedSkills.length > 0)
    if (readOnly || history?.loading || !hasContent || isLoading || sendPending || sendAttempt.current || (!retry && (slash || blocked))) return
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
        if (!retry && (draft || isCurrentSubmission())) setInput(current => current === "" ? submittedInput : current)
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
          {
            id: assistantId,
            role: "assistant",
            content: "",
            timestamp: new Date(),
            metadata: { turnId },
          },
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
          sources:
            reply.sources && reply.sources.length > 0
              ? reply.sources
              : streamedSources.length > 0
                ? streamedSources
                : undefined,
          actions:
            reply.actions && reply.actions.length > 0
              ? reply.actions
              : streamedActions.length > 0
                ? streamedActions
                : undefined,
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
        setMessages((prev) =>
          prev.map((message) => (message.id === assistantId ? assistantMessage : message)),
        )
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
      if (!retry && (active.current || draft)) setInput((current) => current === "" ? submittedInput : current)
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

  const handleCopy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const handleUseAnswerInForm = (text: string) => {
    window.dispatchEvent(
      new CustomEvent("lumiere:ai-form-fill-prompt", {
        detail: { text },
      }),
    )
  }

  const patchDraftInMessages = useCallback(
    (draftId: number, patch: Partial<ChatActionDraftPayload>) => {
      setMessages((prev) =>
        prev.map((message) => {
          if (!message.actions?.length) return message
          return {
            ...message,
            actions: message.actions.map((action) => {
              if (action.type !== "draft" || action.draft?.draftId !== draftId) return action
              return {
                ...action,
                draft: { ...action.draft, ...patch },
              }
            }),
          }
        }),
      )
    },
    [],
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
  }, [config, patchDraftInMessages])

  const handleCiteSource = useCallback(
    async (messageId: string, sourceKey: string, source: ChatMessageSourceRef) => {
      if (!config?.onCiteSource || citeStatus[sourceKey] === "pending" || citeStatus[sourceKey] === "done") {
        return
      }
      setCiteStatus((prev) => ({ ...prev, [sourceKey]: "pending" }))
      try {
        await config.onCiteSource({ messageId, source })
        setCiteStatus((prev) => ({ ...prev, [sourceKey]: "done" }))
      } catch {
        setCiteStatus((prev) => ({ ...prev, [sourceKey]: "error" }))
      }
    },
    [config, citeStatus],
  )

  const handleOpenGuide = async (request: OpenGuideRequest) => {
    if (!config?.onOpenGuide) return
    setGuideError(null)
    try {
      await config.onOpenGuide(request)
    } catch (cause) {
      setGuideError(cause instanceof Error ? cause.message : t("aiChat.guide.openFailed", { defaultValue: "The document could not be opened. Try again." }))
    }
  }

  if (!open || (managedPlacement && !workspaceHost)) return null

  const contextTitle = t("aiChat.workspace.context")
  const panelTitle = config?.title || t("aiChat.title")
  const dockLabel = docked
    ? t("aiChat.workspace.openFull", { defaultValue: "Open full workspace" })
    : t("aiChat.workspace.dockBesideErp", { defaultValue: "Dock beside ERP" })
  const contextDetails = (
    <>
      <section className="space-y-2 border-b px-4 py-3">
        <h4 className="text-xs font-medium text-muted-foreground">{t("aiChat.workspace.modules")}</h4>
        <p className="text-sm font-medium capitalize [overflow-wrap:anywhere]">{moduleLabel ?? t("aiChat.workspace.noModule", { defaultValue: "No active module" })}</p>
        {importCompanyLabel ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{importCompanyLabel}</p> : null}
        {selectionSummary ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{selectionSummary}</p> : null}
      </section>
      {config?.enableFileUpload ? (
        <section className="space-y-2 border-b px-4 py-3">
          <h4 className="text-xs font-medium text-muted-foreground">{t("aiChat.import.filesTitle", { defaultValue: "Import files" })}</h4>
          <ChatFileNames names={importFileNames} />
        </section>
      ) : null}
      <section className="space-y-2 px-4 py-3">
        <h4 className="text-xs font-medium text-muted-foreground">{t("aiChat.deck.selected")}</h4>
        {selectedSkills.length ? (
          <ul className="space-y-1 text-sm">
            {selectedSkills.map(skill => <li key={skill.id} className="[overflow-wrap:anywhere]">{skill.label}</li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{t("aiChat.workspace.noSkills")}</p>}
      </section>
    </>
  )

  const panel = (
    <section
      data-testid="erp-ai-chat-panel"
      data-mode={docked ? "side" : "full"}
      onDragEnter={(event) => {
        if (!isFileDrag(event)) return
        event.preventDefault()
        fileDragDepth.current += 1
        if (fileImportEnabled && !fileImportBusy) setDraggingFiles(true)
      }}
      onDragOver={(event) => {
        if (!isFileDrag(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = fileImportEnabled && !fileImportBusy ? "copy" : "none"
      }}
      onDragLeave={(event) => {
        if (!isFileDrag(event)) return
        fileDragDepth.current = Math.max(0, fileDragDepth.current - 1)
        if (fileDragDepth.current === 0) setDraggingFiles(false)
      }}
      onDrop={(event) => {
        if (!isFileDrag(event)) return
        event.preventDefault()
        event.stopPropagation()
        fileDragDepth.current = 0
        setDraggingFiles(false)
        const files = Array.from(event.dataTransfer.files)
        if (files.length && config?.enableFileUpload) {
          if (slash) setDismissedSlash(slashSignature)
          setOpenTools("files")
        }
        void handleImportFiles(files)
      }}
      aria-label={managedPlacement ? undefined : panelTitle}
      className={cn(
        "@container/chat-workspace relative z-50 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground",
        managedPlacement ? "h-full w-full" : docked
          ? "fixed inset-0 h-dvh w-full lg:relative lg:inset-auto lg:h-full lg:w-[360px] lg:shrink-0 lg:bg-transparent xl:w-[380px] 2xl:w-[420px]"
          : modal ? "h-full w-full" : "fixed inset-0 h-dvh w-full",
      )}
    >
      {draggingFiles ? <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/95 p-6 text-center text-sm" role="status">{t("aiChat.import.dropFiles", { defaultValue: "Drop CSV or XLSX files to attach them" })}</div> : null}
      <header className={cn("flex min-h-[calc(2rem+var(--group-gap))] shrink-0 items-center justify-between gap-3 px-(--panel-padding)", !docked && "border-b border-border")}>
        <div className="flex min-w-0 items-center gap-3">
          <div className="hidden size-8 shrink-0 items-center justify-center rounded-lg @min-[28rem]/chat-workspace:flex">
            <Sparkles className="size-4 text-foreground" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold tracking-tight">{config?.title || t("aiChat.title")}</h2>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 @min-[28rem]/chat-workspace:gap-1.5">
          {history?.onNewChat && !modal && !historyOpen ? (
            <Button variant="ghost" size="sm" className="px-2 pointer-coarse:min-w-11"
              aria-label={t("aiChat.history.newChat")} title={t("aiChat.history.newChat")} onClick={history.onNewChat}>
              <SquarePen aria-hidden="true" />
              <span className="hidden @min-[28rem]/chat-workspace:inline">{t("aiChat.history.newChat")}</span>
            </Button>
          ) : null}
          {history && !modal ? (
            <Button ref={historyToggleRef} variant="ghost" size="icon" className="shrink-0"
              aria-expanded={historyOpen} aria-controls={historyId}
              aria-label={t("aiChat.history.title", { defaultValue: "History" })}
              title={t("aiChat.history.title", { defaultValue: "History" })}
              onClick={history.onToggle}>
              <History className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
          {!docked && !modal && !historyOpen ? (
            <Button variant="ghost" size="icon" className="hidden @min-[58rem]/chat-workspace:inline-flex"
              aria-label={contextTitle} aria-expanded={showContext} aria-controls={contextId}
              onClick={() => setContextVisible(visible => !visible)}>
              <SlidersHorizontal className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
          {!modal ? (
            <Popover>
              <PopoverTrigger render={<Button variant="ghost" size="icon" className={cn(!docked && !historyOpen && "@min-[58rem]/chat-workspace:hidden")} />} aria-label={contextTitle}>
                <SlidersHorizontal className="size-4" aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent align="end" className="max-h-[70dvh] w-72 max-w-[calc(100vw-2rem)] overflow-auto p-0">
                <PopoverTitle className="border-b px-4 py-3">{contextTitle}</PopoverTitle>
                {contextDetails}
              </PopoverContent>
            </Popover>
          ) : null}
          {!modal && onDockToggle ? (
            <Button variant="ghost" size="icon" onClick={() => {
              onDockToggle()
              inputRef.current?.focus()
            }} className="shrink-0" title={dockLabel} aria-label={dockLabel}>
              {docked ? <PanelRightClose className="size-4" /> : <PanelRight className="size-4" />}
            </Button>
          ) : null}
          <Button variant="ghost" size="icon" onClick={onClose} className="shrink-0" aria-label={t("common.close")}>
            <X className="size-4" />
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
      {history ? (
        <aside id={historyId} ref={historyRef} aria-label={t("aiChat.history.title", { defaultValue: "History" })}
          className={cn("min-h-0 min-w-0 bg-muted/20", historyOpen
            ? "w-full @min-[58rem]/chat-workspace:w-72 @min-[58rem]/chat-workspace:shrink-0 @min-[58rem]/chat-workspace:border-r"
            : "hidden")}>
          {historyOpen ? history.content : null}
        </aside>
      ) : null}
      <div className={cn("relative min-h-0 min-w-0 flex-1 flex-col", historyOpen
        ? "hidden @min-[58rem]/chat-workspace:flex"
        : "flex")}>
        {history?.title || history?.actions ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-(--panel-padding) py-2">
            <h3 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{history.title}</h3>
            {!historyOpen ? history.actions : null}
          </div>
        ) : null}
        <ScrollArea className="min-h-0 flex-1 overflow-hidden [&_[data-slot=scroll-area-viewport]]:scroll-py-12" ref={scrollRef} onScrollCapture={event => {
          const target = event.target
          if (target instanceof HTMLElement && target.dataset.slot === "scroll-area-viewport") {
            atBottom.current = target.scrollHeight - target.scrollTop - target.clientHeight < 80
            setShowJumpToLatest(!atBottom.current)
          }
        }}>
          <div className="mx-auto w-full max-w-[768px] px-(--panel-padding) py-(--group-gap) @min-[40rem]/chat-workspace:px-(--group-gap)">
          {sendError || (turnProjection?.settled && "error" in turnProjection) ? <p role="alert" className="break-words text-sm text-destructive">{t("aiChat.requestFailed", { defaultValue: "The assistant request failed. Review the error and your message before sending again." })}</p> : null}
          {guideError ? <p role="alert" className="mb-4 break-words text-sm text-destructive">{guideError}</p> : null}
          {historySaveFailed ? <p role="alert" className="mb-4 break-words rounded-md border p-3 text-sm">{t("aiChat.historySaveFailed", { defaultValue: "Conversation history may not be available after leaving this page. Your answer is still here. Copy anything you need to keep. This warning does not describe whether a business action completed." })}</p> : null}
          {earlierContextUnavailable || (turnProjection?.settled && "reply" in turnProjection && turnProjection.reply.earlierContextUnavailable) ? <p role="status" className="mb-4 text-sm text-muted-foreground">{t("aiChat.history.earlierUnavailable", { defaultValue: "Earlier context is temporarily unavailable." })}</p> : null}
          {history?.loading ? <p role="status" className="mb-4 text-sm text-muted-foreground">{t("aiChat.history.loadingThread", { defaultValue: "Loading conversation…" })}</p> : null}
          {history?.error || history?.unavailable ? (
            <div role="alert" className="mb-4 space-y-2">
              <p className="text-sm text-destructive">{t("aiChat.history.threadUnavailable", { defaultValue: "This conversation could not be opened." })}</p>
              {history.onRetry ? <Button size="sm" variant="outline" onClick={history.onRetry}>{t("common.retry", { defaultValue: "Retry" })}</Button> : null}
            </div>
          ) : null}
          {history?.onLoadOlder || history?.onLatest ? (
            <div className="mb-4 flex flex-wrap gap-2">
              {history.onLoadOlder ? (
                <Button variant="ghost" size="sm" disabled={history.loadingOlder} onClick={() => { void loadOlder() }}>
                  {t("aiChat.history.olderMessages", { defaultValue: "Load older messages" })}
                </Button>
              ) : null}
              {history.onLatest ? (
                <Button variant="ghost" size="sm" disabled={history.loadingOlder} onClick={() => {
                  atBottom.current = true
                  scrollSnapshot.current = null
                  void history.onLatest?.()
                }}>
                  {t("aiChat.history.latestMessages", { defaultValue: "Back to latest messages" })}
                </Button>
              ) : null}
            </div>
          ) : null}
          {!history?.unavailable && importTaskContent ? <div className="mb-(--group-gap) space-y-3" data-testid="erp-ai-chat-import-tasks">{importTaskContent}</div> : null}
          {messages.length === 0 && !pending ? (
              history?.loading || history?.error || readOnly ? null : <div className={cn("flex flex-col justify-center", docked ? "py-8" : "min-h-[48vh] py-12")}>
                <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <span className="inline-block size-1.5 rounded-full bg-primary" aria-hidden="true" />
                  {context?.activeView ?? "Your organization"}
                </div>
                <h3 className={docked ? "text-base font-semibold leading-6 tracking-tight text-foreground" : workspaceStyles.pageTitle}>
                  What would you like to work on?
                </h3>
                <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
                  {config?.welcomeMessage || t("aiChat.emptyState.welcome")}
                </p>
                {!docked ? (
                  <div className="mt-(--group-gap) grid grid-cols-1 gap-2 @min-[40rem]/chat-workspace:grid-cols-2">
                    {assistantStarterIds(context).map((id) => {
                      const starter = assistantStarters[id]
                      const label = t(`aiChat.starters.${id}.label`, { defaultValue: starter.label })
                      const prompt = t(`aiChat.starters.${id}.prompt`, { defaultValue: starter.prompt })
                      return (
                        <button
                          type="button"
                          key={id}
                          onClick={() => {
                            setInput((current) => current.trim() ? `${current}\n\n${prompt}` : prompt)
                            inputRef.current?.focus()
                          }}
                          className="flex min-h-11 items-center gap-3 rounded-(--panel-radius) border border-border bg-card px-(--panel-padding) py-3 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="shrink-0 text-muted-foreground" aria-hidden="true">{iconMap[starter.icon]}</span>
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-(--group-gap) pb-2">
                {messages.map((message) => {
                  const inFlightId = streamingTurnId ?? (turnProjection?.settled === false ? turnProjection.id : null)
                  const streaming = message.role === "assistant" && inFlightId !== null
                    && message.id === `${inFlightId}:assistant`
                  const provisional = streaming || message.stopped === true
                  const output = config?.onOpenGuide ? chatOutputs(message, context, provisional) : undefined
                  const turnId = message.metadata?.turnId
                  const originalQuestion = message.contextRecovery && turnId
                    ? messages.find(entry => entry.role === "user" && entry.metadata?.turnId === turnId && !entry.metadata.historyTruncated)?.content
                    : undefined
                  return (
                  <div
                    key={message.id}
                    data-chat-message-id={message.id}
                    tabIndex={message.id === history?.anchorMessageId ? -1 : undefined}
                    data-testid={`erp-ai-chat-message-${message.role}`}
                    className={cn(
                      "flex w-full",
                      message.role === "user" ? "justify-end" : "justify-start"
                    )}
                  >
                    
                    <div className={cn(
                      "flex min-w-0 flex-col gap-2",
                        message.role === "user" ? "items-end max-w-[90%]" : "items-start w-full"
                    )}>
                      <div className={cn(
                        "max-w-full min-w-0 break-words text-sm leading-6",
                        message.role === "user"
                          ? "rounded-2xl rounded-br-md border border-border/50 bg-card px-4 py-2.5 text-foreground"
                          : "w-full max-w-[72ch] text-foreground"
                      )}>
                        {message.content ? (
                          message.role === "assistant" && !provisional
                            ? <ChatAnswerMarkdown content={output?.body ?? message.content} />
                            : <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
                        ) : null}
                        {message.attachmentNames?.length ? <ChatFileNames names={message.attachmentNames} /> : null}
                        {message.stopped ? (
                          <p role="status" className="mt-2 text-xs font-medium text-muted-foreground">
                            {message.content
                              ? t("aiChat.progress.partial", { defaultValue: "Reply stopped. Partial reply only." })
                              : t("aiChat.progress.stopped", { defaultValue: "Reply stopped." })}
                          </p>
                        ) : null}
                        {message.metadata?.historyTruncated ? (
                          <p className="text-sm text-muted-foreground">{t("aiChat.history.messageTruncated", {
                            defaultValue: "Part of this saved message exceeds the history display limit.",
                          })}</p>
                        ) : null}
                      </div>
                      {message.role === "assistant" && !provisional && !readOnly && message.contextRecovery === "saved_import" && onOpenSavedImports && (
                        <Button type="button" size="sm" variant="outline" onClick={onOpenSavedImports}>
                          {t("settings.importTask.continueShortcut", { defaultValue: "Continue saved import" })}
                        </Button>
                      )}
                      {message.role === "assistant" && !provisional && !readOnly && message.contextRecovery && message.contextRecovery !== "saved_import" && (
                        <div className="flex flex-wrap gap-2">
                          {enableChatAttachments && (
                            <Button type="button" size="sm" variant="outline" aria-controls={filesId} disabled={isLoading || sendPending} onClick={() => {
                              if (slash) setDismissedSlash(slashSignature)
                              setOpenTools("files")
                              inputRef.current?.focus()
                            }}>
                              {t("aiChat.recovery.attachSource", { defaultValue: "Attach source" })}
                            </Button>
                          )}
                          {originalQuestion && turnId && (onStreamMessage || onSendMessage) && (
                            <Button type="button" size="sm" variant="outline" disabled={isLoading || sendPending || history?.loading} onClick={() => void handleSend({ turnId, question: originalQuestion })}>
                              {attachmentFiles.length
                                ? t("aiChat.recovery.retryAttached", { defaultValue: "Retry with attached source" })
                                : t("aiChat.recovery.retryQuestion", { defaultValue: "Retry question" })}
                            </Button>
                          )}
                        </div>
                      )}
                      {message.role === "assistant" && !provisional && message.recoveryPath === "/ai-skills" && (
                        canOpenSkillSetup ? (
                          <a className="text-sm font-medium text-primary underline underline-offset-4" href={message.recoveryPath}>
                            {t("aiSkills.title")}
                          </a>
                        ) : (
                          <p className="text-sm text-muted-foreground">{t("aiChat.skillSetupUnavailable", { defaultValue: "Ask your Lumière administrator to check AI setup for this company." })}</p>
                        )
                      )}
                      {message.role === "assistant" && !provisional ? (
                        message.importTaskIds?.length && renderImportTask
                          ? message.importTaskIds.map(taskId => <Fragment key={taskId}>{renderImportTask(taskId)}</Fragment>)
                          : message.importTasks?.map(status => <ImportTaskStatusCard key={status.taskId} status={status} companyId={context?.companyId} />)
                      ) : null}
                      {output && <OutputCards messageId={message.id} outputs={output.outputs} missing={output.missing} onOpen={handleOpenGuide} />}
                      {message.role === "assistant" && !provisional && (() => {
                        const { labels, more } = followUpAnchorLabels(message.sources)
                        if (labels.length === 0) return null
                        const dismissed = dismissedAnchorMessages.has(message.id)
                        const label = labels.join(", ")
                        return (
                          <div className="flex w-full max-w-full flex-wrap items-center gap-2 text-xs leading-5 text-muted-foreground" data-testid="follow-up-anchor-note">
                            <span>
                              {more > 0
                                ? t("aiChat.followUp.usingMore", { label, more })
                                : t("aiChat.followUp.using", { label })}
                            </span>
                            {config?.onClearFollowUpAnchors ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="min-h-(--control-height) px-2 text-xs"
                                disabled={dismissed}
                                aria-label={t("aiChat.followUp.clearLabel")}
                                onClick={() => {
                                  config.onClearFollowUpAnchors?.()
                                  setDismissedAnchorMessages(prev => new Set(prev).add(message.id))
                                }}
                              >
                                {dismissed ? t("aiChat.followUp.cleared") : t("aiChat.followUp.clear")}
                              </Button>
                            ) : null}
                          </div>
                        )
                      })()}
                      {message.role === "assistant" && !provisional && message.sources != null && message.sources.length > 0 && (
                        <details className="group w-full max-w-full text-xs leading-5 text-muted-foreground">
                          <summary className="inline-flex min-h-(--control-height) pointer-coarse:min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md px-1 font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                            <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-90" />
                            {t("aiChat.sources")} <span className="text-muted-foreground">{message.sources.length}</span>
                          </summary>
                          <ul className="space-y-2 rounded-lg border border-border bg-card p-3">
                            {(message.sources as ChatMessageSourceRef[]).map((src, i) => {
                              const scope = src.entity_type ?? src.source_kind ?? "ref"
                              const idLabel =
                                src.entity_id != null && String(src.entity_id) !== ""
                                  ? String(src.entity_id)
                                  : src.passage_id != null
                                    ? String(src.passage_id)
                                    : null
                              const citationLabel =
                                src.label ??
                                (idLabel != null ? `${scope} #${idLabel}` : scope)
                              const isLive = src.kind === "live" || src.trust === "authoritative"
                              const isWeb = src.kind === "web"
                              const badgeLabel = isWeb
                                ? "Web"
                                : isLive
                                  ? t("aiChat.sourceLive")
                                  : src.kind === "activity"
                                    ? t("aiChat.sourceActivity")
                                    : t("aiChat.sourceMemory")
                              const sourceKey = `${message.id}-src-${i}`
                              const canCite = config?.onCiteSource != null && src.kind === "passage" && src.passage_id != null
                              const status = citeStatus[sourceKey]
                              return (
                                <li key={sourceKey} className="[overflow-wrap:anywhere]">
                                  <span
                                    className={cn(
                                      "mr-1 inline-flex rounded px-1 py-px text-[11px] font-medium uppercase tracking-wide",
                                      isLive
                                        ? "bg-success/15 text-success"
                                        : "bg-muted text-muted-foreground",
                                    )}
                                    title={
                                      src.snapshot_at
                                        ? t("aiChat.sourceAsOf", { time: src.snapshot_at })
                                        : undefined
                                    }
                                  >
                                    {badgeLabel}
                                  </span>
                                  {renderCitation?.(src) ?? (src.source_kind === "managed_document_selection" && config?.onOpenDocumentSource ? (
                                    <button type="button" className="text-start text-primary underline-offset-2 hover:underline"
                                      onClick={() => config.onOpenDocumentSource?.(src)}>
                                      {citationLabel}
                                    </button>
                                  ) : src.href ? (
                                    <a
                                      href={src.href}
                                      className="text-primary hover:underline underline-offset-2"
                                    >
                                      {citationLabel}
                                    </a>
                                  ) : (
                                    citationLabel
                                  ))}
                                  {src.score != null && src.kind !== "live" ? ` · ${src.score.toFixed(2)}` : ""}
                                  {src.excerpt ? ` — ${src.excerpt}` : ""}
                                  {canCite && (
                                    <button
                                      type="button"
                                      disabled={status === "pending" || status === "done"}
                                      onClick={() => handleCiteSource(message.id, sourceKey, src)}
                                      className={cn(
                                        "ml-1.5 inline-flex items-center gap-0.5 rounded px-1 py-px text-[11px] font-medium underline-offset-2",
                                        status === "done"
                                          ? "text-success"
                                          : status === "error"
                                            ? "text-destructive hover:underline"
                                            : "text-primary hover:underline",
                                      )}
                                    >
                                      {status === "pending" ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : status === "done" ? (
                                        <Check className="h-3 w-3" />
                                      ) : null}
                                      {status === "pending"
                                        ? t("aiChat.citeSourcePending")
                                        : status === "done"
                                          ? t("aiChat.citeSourceDone")
                                          : status === "error"
                                            ? t("aiChat.citeSourceError")
                                            : t("aiChat.citeSource")}
                                    </button>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        </details>
                      )}
                      {message.role === "assistant" && !provisional && message.actions != null && message.actions.length > 0 && (
                        <div className="mt-2 w-full min-w-0 space-y-3">
                          {message.actions.map((action) => {
                            if (config?.canDisplayAction && !config.canDisplayAction(action)) return null
                            if (action.type === "draft" && action.draft) return (
                              <AiActionDraftCard
                                key={action.id}
                                draft={action.draft}
                                scopeKey={config?.actionDraftScopeKey}
                                watchForApproval={open && !readOnly}
                                renderSalesContinuation={open && !readOnly ? config?.renderSalesContinuation : undefined}
                                onApprove={
                                  !readOnly && config?.onApproveActionDraft ? handleApproveDraft : undefined
                                }
                                onReject={
                                  !readOnly && config?.onRejectActionDraft ? handleRejectDraft : undefined
                                }
                                onUpdateDraft={
                                  !readOnly && config?.onUpdateActionDraft ? handleUpdateDraft : undefined
                                }
                                onRefresh={config?.onRefreshActionDraft ? handleRefreshDraft : undefined}
                              />
                            )
                            if (action.type !== "native" || !action.nativeAction) return null
                            const key = JSON.stringify([message.metadata?.turnId ?? message.id, action.id, action.nativeAction])
                            return (
                              <AiNativeActionCard
                                key={key}
                                action={action.nativeAction}
                                label={action.label}
                                onOpen={config?.onNativeAction ? (nativeAction) => config.onNativeAction?.(nativeAction, message.id) : undefined}
                                presentation={{
                                  state: nativePresentation.get(key),
                                  onChange: state => setNativePresentation(previous => {
                                    const next = new Map(previous)
                                    next.delete(key)
                                    if (state) next.set(key, state)
                                    const oldest = next.keys().next().value
                                    if (next.size > 50 && oldest !== undefined) next.delete(oldest)
                                    return next
                                  }),
                                }}
                              />
                            )
                          })}
                        </div>
                      )}
                      {!provisional ? <div className="flex flex-wrap items-center gap-(--item-padding) pt-1">
                        <span className="text-[11px] text-muted-foreground">
                          {message.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                        {message.role === "assistant" && message.content && (
                          <button
                            type="button"
                            onClick={() => void handleCopy(message.content, message.id)}
                            className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring transition-colors pointer-coarse:size-11"
                            aria-label="Copy answer"
                            title="Copy answer"
                          >
                            {copiedId === message.id ? (
                              <Check className="h-3 w-3 text-success" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                        {message.role === "assistant" && message.content && !readOnly && (
                          <button
                            type="button"
                            onClick={() => handleUseAnswerInForm(message.content)}
                            className="inline-flex min-h-8 items-center rounded-md px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring transition-colors pointer-coarse:min-h-11"
                          >
                            Use in form
                          </button>
                        )}
                        {message.role === "assistant" && message.metadata?.runId != null ? (
                          <a
                            href={`/ai-harness?runId=${message.metadata.runId}${message.metadata.companyId ? `&companyId=${message.metadata.companyId}` : ""}`}
                            className="inline-flex min-h-8 items-center text-xs text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                          >
                            Inspect run
                          </a>
                        ) : null}
                        {renderMessageActions?.(message)}
                        {message.metadata?.tokens != null ? (
                          <span className="text-[11px] text-muted-foreground">
                            {message.metadata.tokens}t
                          </span>
                        ) : null}
                      </div> : null}
                    </div>
                  </div>
                )})}
                {pending && (
                  <ChatReplyProgress progress={turnProgress} stopping={stopping} />
                )}
              </div>
            )}
          </div>
        </ScrollArea>
        {showJumpToLatest && !historyOpen ? (
          <div className="pointer-events-none relative -mt-10 mb-1 flex h-9 shrink-0 justify-center">
            <Button type="button" variant="outline" size="sm" className="pointer-events-auto gap-1.5 bg-background" onClick={jumpToLatest}>
              <ArrowDown className="size-3.5" aria-hidden="true" />
              {t("aiChat.progress.jumpToLatest", { defaultValue: "Jump to latest" })}
            </Button>
          </div>
        ) : null}
        {readOnly ? (
          history?.archived ? <p className="shrink-0 border-t px-4 py-3 text-sm text-muted-foreground">{t("aiChat.history.restoreToContinue", { defaultValue: "Restore this conversation to continue." })}</p> : null
        ) : <div className="relative flex max-h-[55%] shrink-0 flex-col pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
        {!slash && showCommands && filteredCommands.length > 0 && (
            <div
              className="absolute bottom-full left-4 right-4 z-20 mb-2 overflow-auto rounded-xl border border-border bg-popover p-1 shadow-lg max-h-[240px]"
            >
              <div className="p-1.5 border-b border-border">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1.5">
                  <AtSign className="h-2.5 w-2.5" />
                  <span>{t("aiChat.commands")}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <kbd className="px-1 py-0.5 bg-muted rounded text-[11px]">Tab</kbd>
                  </span>
                </div>
              </div>
              <div className="p-1">
                {Object.entries(groupedCommands).map(([category, cmds]) => (
                  <div key={category} className="mb-1.5 last:mb-0">
                    <div className="px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                      {category}
                    </div>
                    {cmds.map((cmd) => {
                      const globalIndex = filteredCommands.indexOf(cmd)
                      return (
                        <button
                          type="button"
                          key={cmd.id}
                          onClick={() => insertCommand(cmd)}
                          className={cn(
                            "w-full flex items-center gap-2 px-1.5 py-1.5 rounded-md text-left transition-colors",
                            globalIndex === selectedCommandIndex
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-muted/50"
                          )}
                        >
                          <div className={cn(
                            "w-5 h-5 rounded flex items-center justify-center border text-[11px]",
                            categoryColors[cmd.category]
                          )}>
                            {iconMap[cmd.icon] || <Command className="h-3 w-3" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <span className="text-xs font-medium">@{cmd.name}</span>
                            <p className="text-xs text-muted-foreground truncate">{cmd.description}</p>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        {/* Expanded ERP forms must leave room to review and operate the conversation. */}
        <div className="mx-auto min-h-0 w-full max-w-[768px] overflow-y-auto overscroll-contain px-(--panel-padding) @min-[40rem]/chat-workspace:px-(--group-gap)">
          <div ref={skillsRef} id={skillsId} hidden={!showSkills} className="max-h-[32dvh] overflow-y-auto">
            {showSkills && <ActionSkillList className="mb-3" items={skills.map(skill => ({ ...skill, icon: iconMap[skill.icon ?? ""] ?? <Sparkles className="size-4" /> }))}
              selectedIds={selectedSkills.map(skill => skill.id)} activeId={focusedSkillId} matchingIds={filter ? matchingSkills.map(skill => skill.id) : undefined}
              disabled={pending} onToggle={toggleSkill} onActiveChange={setActiveSkillId}
              query={slash?.query ?? skillQuery} personal={personal} onClose={() => openTool(null)}
              onSearch={value => {
                if (slash) {
                  setInput(input.slice(0, slash.start) + input.slice(slash.end))
                  setComposerCaret(slash.start)
                  setOpenTools("skills")
                }
                setSkillQuery(value)
              }} />}
            {showWorkbench ? (
              <a href="/ai-harness" target="_blank" rel="noreferrer" className="mb-3 inline-block text-xs text-primary hover:underline">
                {t("aiHarness.title")}
              </a>
            ) : null}
          </div>
          {config?.enableFileUpload || enableChatAttachments ? (
            <div id={filesId} hidden={!showFiles} className="mb-3 max-h-[30dvh] space-y-3 overflow-y-auto rounded-lg border bg-card p-3">
              {enableChatAttachments ? (
                <section ref={attachmentRef} aria-labelledby={attachmentHeadingId} className="space-y-2">
                  <h3 id={attachmentHeadingId} className="text-sm font-semibold">{t("aiChat.attachments.title", { defaultValue: "Question attachments" })}</h3>
                  <p className="text-xs text-muted-foreground">{t("aiChat.attachments.help")}</p>
                  {attachmentFiles.length === 0 ? <p className="text-xs text-muted-foreground">{t("aiChat.attachments.empty", { defaultValue: "No files attached to this question." })}</p> : null}
                  <FileUploadField multiple accept={CHAT_FILE_ACCEPT}
                    data-testid="erp-ai-chat-context-file-input"
                    chooseTestId="erp-ai-chat-attach-context"
                    disabled={isLoading}
                    chooseLabel={t("aiChat.attachments.choose")}
                    files={attachmentFiles.map((file, index) => ({ id: String(index), name: file.name, size: file.size }))}
                    onRemove={(id) => {
                      setAttachmentError(null)
                      setAttachmentDraft({ scope: fileScope, files: attachmentFiles.filter((_, index) => String(index) !== id) })
                    }}
                    removeLabel={(name) => t("aiChat.attachments.remove", { name })}
                    error={attachmentError ?? undefined}
                    onSelect={(files) => {
                      const next = [...attachmentFiles, ...files]
                      if (next.length > CHAT_FILE_LIMIT || next.some(file => !isChatAttachmentFile(file.name, file.size))) {
                        setAttachmentError(t("aiChat.attachments.invalid"))
                        return
                      }
                      setAttachmentError(null)
                      setAttachmentDraft({ scope: fileScope, files: next })
                    }}
                  />
                </section>
              ) : null}
              {config?.enableFileUpload ? (
                <section ref={importFilesRef} aria-labelledby={importHeadingId} className="space-y-2 [&:not(:first-child)]:border-t [&:not(:first-child)]:pt-3">
                  <h3 id={importHeadingId} className="text-sm font-semibold">{t("aiChat.import.filesTitle", { defaultValue: "Import files" })}</h3>
                  <ChatFileNames names={importFileNames} showEmpty={!fileImportBusy && !fileImportError} />
                  <FileUploadField
                    multiple
                    accept=".csv,.xlsx"
                    data-testid="erp-ai-chat-file-input"
                    chooseTestId="erp-ai-chat-attach"
                    disabled={!fileImportEnabled || fileImportBusy}
                    aria-label={t("aiChat.import.chooseFiles", { defaultValue: "Choose import files" })}
                    chooseLabel={t("aiChat.workspace.addFiles")}
                    onSelect={(files) => void handleImportFiles(files)}
                    status={fileImportBusy ? t("aiChat.import.savingAttachments", { defaultValue: "Saving attachments…" }) : undefined}
                    error={fileImportError}
                  />
                </section>
              ) : null}
            </div>
          ) : null}
          {!config?.enableFileUpload && fileImportError ? <p role="alert" className="mx-auto mb-2 max-w-[790px] break-words text-sm text-destructive">{fileImportError}</p> : null}
          {composerContext}
          <div className="w-full rounded-2xl border border-border bg-muted/40 p-2 transition-colors focus-within:border-ring">
            {moduleLabel || importCompanyLabel || selectionSummary || focusedFileNames ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 pt-1 text-xs text-muted-foreground"
                data-testid="assistant-composer-scope">
                {importCompanyLabel ? (
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1.5" title={importCompanyLabel}>
                    <Building2 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate font-medium text-foreground">{importCompanyLabel}</span>
                  </span>
                ) : null}
                {moduleLabel ? (
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                    <Layers3 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate capitalize">{moduleLabel}{activeViewLabel ? ` · ${activeViewLabel}` : ""}</span>
                  </span>
                ) : null}
                {selectionSummary ? (
                  <ChatScopeChip
                    label={selectionSummary}
                    icon={<CheckSquare className="size-3 shrink-0" aria-hidden="true" />}
                    clearLabel={t("aiChat.workspace.clearSelection", { defaultValue: "Remove selected record from chat" })}
                    onClear={onClearSelection && (() => { onClearSelection(); inputRef.current?.focus() })}
                  />
                ) : null}
                {focusedFileNames ? (
                  <ChatScopeChip
                    label={focusedFileNames.length === 1 ? focusedFileNames[0]! : t("aiChat.workspace.focusedFiles", { defaultValue: "{{count}} files in this message", count: focusedFileNames.length })}
                    title={focusedFileNames.join(", ")}
                    icon={<Paperclip className="size-3 shrink-0" aria-hidden="true" />}
                    clearLabel={t("aiChat.workspace.clearFiles", { defaultValue: "Remove files from this message" })}
                    onClear={onClearImportFocus && (() => { onClearImportFocus(); inputRef.current?.focus() })}
                  />
                ) : null}
              </div>
            ) : null}
            <SelectedSkills selected={selectedSkills} disabled={pending} unavailable={unavailable} onRemove={removeSkill} />
            {stock && !unavailable && <div className="space-y-1 px-2 py-1 text-xs">
              <label className="flex items-center justify-between gap-2">
                {t("aiChat.deck.stockThreshold")}
                <Input type="number" min={0} step="any" value={stock.threshold} disabled={pending}
                  className="max-w-28" placeholder="0" aria-invalid={Boolean(stock.threshold) && threshold === undefined}
                  onChange={event => skillDraft.replace(selectedSkills.map(item => item === stock ? { ...stock, threshold: event.target.value } : item))}
                />
              </label>
              {incompatible && <p role="alert" className="text-destructive">{t("aiChat.deck.stockStandalone")}</p>}
            </div>}
            <Textarea
              variant="plain"
              ref={inputRef}
              data-testid="erp-ai-chat-input"
              value={input}
              onChange={(event) => { setInput(event.target.value); setComposerCaret(event.target.selectionStart) }}
              onSelect={(event) => setComposerCaret(event.currentTarget.selectionStart)}
              onKeyDown={handleKeyDown}
              placeholder={config?.placeholder || t("aiChat.placeholder")}
              rows={2}
              aria-label="Message Lumière assistant"
              className="block field-sizing-content min-h-[50px] max-h-[180px] w-full resize-none rounded-none border-0 bg-transparent px-2 pt-2 text-sm leading-6 text-foreground shadow-none pointer-coarse:text-base placeholder:text-muted-foreground focus:outline-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex min-h-10 items-center justify-between gap-2 ps-2">
              <ComposerAddMenu
                onSkills={() => openTool("skills")}
                onWorkflow={onPrepareWorkflow ? () => onPrepareWorkflow(input) : undefined}
                onAttach={enableChatAttachments ? () => openTool("attach") : undefined}
                onImport={fileImportEnabled ? () => openTool("import") : undefined}
                onReference={commands.length ? () => {
                  openTool(null)
                  setPickingReference(true)
                  setCommandFilter("")
                  setSelectedCommandIndex(0)
                  setShowCommands(true)
                } : undefined}
              />
              {canRequestOutput ? <OutputSelector format={outputFormat} onChange={setOutputFormat} disabled={pending || Boolean(history?.loading)} /> : (
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                <kbd className="rounded bg-muted px-1 py-0.5">/</kbd> {t("aiChat.deck.skills")} · <kbd className="rounded bg-muted px-1 py-0.5">@</kbd> {t("aiChat.hints.cmds")}
              </span>
              )}
              {canStopReply || stopping ? (
                <Button type="button" size="icon" variant="outline"
                  data-testid="erp-ai-chat-stop"
                  className="size-9 shrink-0 rounded-(--panel-radius) pointer-coarse:size-11"
                  disabled={stopping}
                  aria-label={t("aiChat.progress.stop", { defaultValue: "Stop reply" })}
                  title={t("aiChat.progress.stop", { defaultValue: "Stop reply" })}
                  onClick={() => { setStopping(true); onStopReply?.(); inputRef.current?.focus() }}>
                  <Square className="size-3.5 fill-current" aria-hidden="true" />
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon"
                  data-testid="erp-ai-chat-send"
                  onClick={() => void handleSend()}
                  disabled={(!input.trim() && selectedSkills.length === 0) || pending || blocked || history?.loading || slash !== null}
                  className="size-9 shrink-0 rounded-(--panel-radius) pointer-coarse:size-11"
                  aria-label="Send message"
                >
                  {pending ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : <Send className="size-4" aria-hidden="true" />}
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1 py-1">
          {agentOptions && agentOptions.length > 0 && onAgentChange ? (
            <div className="flex min-w-0 items-center gap-1">
              <User className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Select value={selectedAgent ?? "default"} onValueChange={onAgentChange}>
                <SelectTrigger
                  data-testid="erp-ai-chat-agent"
                  className="max-w-[12rem] border-transparent bg-transparent text-xs"
                  aria-label="AI agent"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">Organization default</SelectItem>
                  {agentOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {contextOptions && contextOptions.length > 0 && onContextChange ? (
            <div className="flex min-w-0 items-center gap-1">
              <Layers3 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Select
                value={String(selectedContext ?? contextOptions[0]?.value ?? "")}
                onValueChange={(nextValue) => onContextChange(nextValue)}
              >
                <SelectTrigger
                  data-testid="erp-ai-chat-context"
                  className="max-w-[10rem] border-transparent bg-transparent text-xs"
                  aria-label={t("aiChat.workspace.contextSelect", { defaultValue: "Assistant context" })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from(new Set(contextOptions.map((option) => option.group))).map((group) => (
                    <SelectGroup key={group}>
                      <SelectLabel>{group}</SelectLabel>
                      {contextOptions
                        .filter((option) => option.group === group)
                        .map((option) => (
                          <SelectItem key={option.value} value={String(option.value)}>
                            {option.label}
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
            {config?.enableFileUpload || enableChatAttachments ? (
              <Button variant="ghost" size="sm" className="h-(--control-height) gap-1.5 px-2 text-xs"
                aria-controls={filesId} aria-expanded={showFiles}
                onClick={() => openTool(showFiles ? null : enableChatAttachments ? "attach" : "import")}>
                <Files className="size-4 text-muted-foreground" aria-hidden="true" />
                {t("aiChat.workspace.files")}
                {(importFileNames?.length ?? 0) + attachmentFiles.length > 0 ? <span>{(importFileNames?.length ?? 0) + attachmentFiles.length}</span> : null}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" className="h-(--control-height) gap-1.5 px-2 text-xs"
              aria-controls={skillsId} aria-expanded={showSkills}
              onClick={() => openTool(showSkills ? null : "skills")}>
              <Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
              {t("aiChat.deck.cards")}
              {selectedSkills.length ? <span>{selectedSkills.length}</span> : null}
            </Button>
          {config?.guideLibraryHref && safeGuideHref(config.guideLibraryHref) ? <a href={safeGuideHref(config.guideLibraryHref)} className="flex min-h-8 items-center gap-2 text-xs text-primary hover:underline pointer-coarse:min-h-11"><BookOpen className="size-3.5" aria-hidden="true" />{t("aiChat.guide.library", { defaultValue: "Saved guides" })}</a> : null}
          </div>
        </div>
        </div>}
      </div>
      {!docked && !modal ? (
        <aside
          id={contextId}
          aria-label={contextTitle}
          className={cn("hidden w-72 shrink-0 overflow-y-auto overscroll-contain border-l border-border bg-muted/30 @min-[75rem]/chat-workspace:w-80", showContext && "@min-[58rem]/chat-workspace:block")}
        >
          <h3 className="border-b px-4 py-3 text-sm font-semibold">{contextTitle}</h3>
          {contextDetails}
        </aside>
      ) : null}
      </div>
      {overlayContent}
    </section>
  )
  // Error help covers the viewport while leaving the original editor mounted.
  if (modal) {
    return (
      <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
        <ErpModalContent viewport="fullscreen" showCloseButton={false} initialFocus={inputRef}>
          <DialogTitle className="sr-only">{panelTitle}</DialogTitle>
          <ErpModalBody padding="none" scroll="contained" className="[@media(max-height:24rem)]:h-dvh">
            {panel}
          </ErpModalBody>
        </ErpModalContent>
      </Dialog>
    )
  }
  return workspaceHost ? (
    <WorkspaceToolSurface container={workspaceHost} docked={docked} label={panelTitle} onClose={onClose} initialFocus={() => historyOpen
      ? historyRef.current?.querySelector<HTMLElement>("[data-assistant-history-search]") ?? historyToggleRef.current
      : inputRef.current ?? historyToggleRef.current}>
      {panel}
    </WorkspaceToolSurface>
  ) : panel
}

function ChatFileNames({ names, showEmpty = true }: { names?: readonly string[]; showEmpty?: boolean }) {
  const { t } = useTranslation()
  if (!names?.length) {
    return showEmpty ? <p className="text-xs text-muted-foreground">{t("aiChat.import.noFiles", { defaultValue: "No import files added." })}</p> : null
  }
  return (
    <ul className="max-h-32 space-y-1 overflow-y-auto text-xs">
      {names.map((name, index) => <li className="min-w-0" key={index}><FileIdentity fileName={name} /></li>)}
    </ul>
  )
}

function ChatReplyProgress({ progress, stopping }: { progress: AIChatPanelProps["turnProgress"]; stopping: boolean }) {
  const { t } = useTranslation()
  const labels = {
    sending: t("aiChat.progress.sending", { defaultValue: "Sending message…" }),
    answering: t("aiChat.progress.answering", { defaultValue: "Writing reply…" }),
    preparing_draft: t("aiChat.progress.preparingDraft", { defaultValue: "Preparing a draft for review…" }),
    saving_reply: t("aiChat.progress.savingReply", { defaultValue: "Saving reply to history…" }),
    stopping: t("aiChat.progress.stopping", { defaultValue: "Stopping reply…" }),
  }
  return (
    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground" role="status">
      <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
      {labels[stopping ? "stopping" : progress ?? "sending"]}
    </div>
  )
}

function ChatScopeChip({ label, title = label, icon, clearLabel, onClear }: {
  label: string
  title?: string
  icon: React.ReactNode
  clearLabel: string
  onClear?: () => void
}) {
  return (
    <Badge variant="outline" className="h-auto min-w-0 max-w-full gap-1 truncate px-1.5 py-0 text-xs" title={title}>
      {icon}
      <span className="truncate">{label}</span>
      {onClear ? (
        <button type="button"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11"
          aria-label={clearLabel} onClick={onClear}>
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </Badge>
  )
}
