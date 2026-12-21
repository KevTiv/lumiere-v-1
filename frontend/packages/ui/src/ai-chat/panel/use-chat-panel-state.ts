"use client"

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react"
import type { AIChatConfig, AtCommand, ChatMessage } from "@/lib/ai-chat-types"
import { useTranslation } from "@lumiere/i18n"
import { chatImportInstructionMode, validateChatImportFiles, type ChatImportInitialMode } from "../../lib/chat-import-files"
import { matchingChatSkills, slashSkillToken } from "../../lib/chat-skill-search"
import { isLowStockChoice, selectionUnavailable, stockThreshold, type ComposerSkill, type useChatSkillDraft, type usePersonalInstructions } from "../use-chat-skills"
import { buildBuiltInChatSkills, isFileDrag, type AIChatHistory, type AIChatPanelProps, type ChatTurnProjection, type LocalChatMessage } from "./types"

export function useChatFileAndDragState(params: {
  fileScope: string
  fileImportEnabled: boolean
  enableChatAttachments: boolean
  enableFileUpload: boolean
  onImportFiles?: (files: File[], initialMode?: ChatImportInitialMode) => Promise<void>
  input: string
  active: MutableRefObject<boolean>
  sendAttempt: MutableRefObject<object | null>
  setIsLoading: Dispatch<SetStateAction<boolean>>
  onOpenFilesForDrop: () => void
}) {
  const { t } = useTranslation()
  const {
    fileScope, fileImportEnabled, enableChatAttachments, enableFileUpload, onImportFiles,
    input, active, sendAttempt, setIsLoading, onOpenFilesForDrop,
  } = params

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
  }, [fileScope, enableChatAttachments, sendAttempt, setIsLoading])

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
      setFileImport({
        scope: fileScope,
        busy: false,
        error: t(`aiChat.import.${problem.code}`, {
          defaultValue: defaults[problem.code],
          fileName: "fileName" in problem ? problem.fileName : undefined,
        }),
      })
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
      if (isCurrent()) {
        setFileImport({
          scope: fileScope,
          busy: false,
          error: error instanceof Error
            ? error.message
            : t("aiChat.import.failed", { defaultValue: "Import preparation could not be started. Check the saved task before trying again." }),
        })
      }
    } finally {
      if (fileImportAttempt.current === attempt) fileImportAttempt.current = null
    }
  }

  const dragHandlers = {
    onDragEnter: (event: DragEvent) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      fileDragDepth.current += 1
      if (fileImportEnabled && !fileImportBusy) setDraggingFiles(true)
    },
    onDragOver: (event: DragEvent) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = fileImportEnabled && !fileImportBusy ? "copy" : "none"
    },
    onDragLeave: (event: DragEvent) => {
      if (!isFileDrag(event)) return
      fileDragDepth.current = Math.max(0, fileDragDepth.current - 1)
      if (fileDragDepth.current === 0) setDraggingFiles(false)
    },
    onDrop: (event: DragEvent) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      fileDragDepth.current = 0
      setDraggingFiles(false)
      const files = Array.from(event.dataTransfer.files)
      if (files.length && enableFileUpload) onOpenFilesForDrop()
      void handleImportFiles(files)
    },
  }

  return {
    currentFileScope,
    draggingFiles,
    fileImportBusy,
    fileImportError,
    attachmentFiles,
    attachmentError,
    setAttachmentError,
    setAttachmentDraft,
    handleImportFiles,
    dragHandlers,
  }
}

export function useChatScrollAndFocus(params: {
  open: boolean
  docked: boolean
  managedPlacement: boolean
  historyOpen: boolean
  readOnly: boolean
  conversationKey?: string
  history?: AIChatHistory
  initialMessages?: ChatMessage[]
  localMessages: LocalChatMessage[]
  turnProjection?: ChatTurnProjection
  inputRef: RefObject<HTMLTextAreaElement | null>
  historyRef: RefObject<HTMLElement | null>
  historyToggleRef: RefObject<HTMLButtonElement | null>
}) {
  const {
    open, docked, managedPlacement, historyOpen, readOnly, conversationKey,
    history, initialMessages, localMessages, turnProjection,
    inputRef, historyRef, historyToggleRef,
  } = params

  const scrollRef = useRef<HTMLDivElement>(null)
  const lastHistoryOpen = useRef(false)
  const scrollSnapshot = useRef<{ height: number; top: number } | null>(null)
  const atBottom = useRef(true)
  const lastAnchor = useRef<string | null>(null)
  const previousConversationFocus = useRef<string | undefined>(undefined)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)

  useEffect(() => {
    if (open && historyOpen && !lastHistoryOpen.current) {
      historyRef.current?.querySelector<HTMLElement>("[data-assistant-history-search]")?.focus()
    } else if (!historyOpen && lastHistoryOpen.current) {
      historyToggleRef.current?.focus()
    }
    lastHistoryOpen.current = open && historyOpen
  }, [open, historyOpen, historyRef, historyToggleRef])

  useEffect(() => {
    if (open && !historyOpen && !history?.anchorMessageId && !readOnly && conversationKey && previousConversationFocus.current !== conversationKey) {
      inputRef.current?.focus()
      previousConversationFocus.current = conversationKey
    }
  }, [open, historyOpen, history?.anchorMessageId, readOnly, conversationKey, inputRef])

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
    } else if (atBottom.current) {
      viewport.scrollTop = viewport.scrollHeight
    }
  }, [open, historyOpen, history?.anchorMessageId, history?.loading, initialMessages, localMessages, turnProjection])

  useEffect(() => {
    if (open && !managedPlacement) inputRef.current?.focus()
  }, [open, docked, managedPlacement, inputRef])

  const loadOlder = async () => {
    const viewport = scrollRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (viewport) scrollSnapshot.current = { height: viewport.scrollHeight, top: viewport.scrollTop }
    try { await history?.onLoadOlder?.() }
    catch { scrollSnapshot.current = null }
  }

  const resetToLatest = () => {
    atBottom.current = true
    scrollSnapshot.current = null
    void history?.onLatest?.()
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

  return {
    scrollRef,
    atBottom,
    showJumpToLatest,
    setShowJumpToLatest,
    loadOlder,
    resetToLatest,
    jumpToLatest,
  }
}

export function useChatAtCommands(params: {
  input: string
  setInput: (value: SetStateAction<string>) => void
  commands: readonly AtCommand[]
  inputRef: RefObject<HTMLTextAreaElement | null>
}) {
  const { input, setInput, commands, inputRef } = params
  const [pickingReference, setPickingReference] = useState(false)
  const [showCommands, setShowCommands] = useState(false)
  const [commandFilter, setCommandFilter] = useState("")
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)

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

  const filteredCommands = commands.filter(
    (cmd) =>
      cmd.name.toLowerCase().includes(commandFilter.toLowerCase()) ||
      cmd.description.toLowerCase().includes(commandFilter.toLowerCase()) ||
      cmd.keywords.some((k) => k.toLowerCase().includes(commandFilter.toLowerCase())),
  )

  const groupedCommands = filteredCommands.reduce((acc, cmd) => {
    if (!acc[cmd.category]) acc[cmd.category] = []
    acc[cmd.category].push(cmd)
    return acc
  }, {} as Record<string, AtCommand[]>)

  const insertCommand = useCallback((cmd: AtCommand) => {
    const atIndex = input.lastIndexOf("@")
    const prefix = pickingReference ? input + (/\S$/.test(input) ? " " : "") : input.slice(0, atIndex)
    setInput(prefix + `@${cmd.name} `)
    setShowCommands(false)
    inputRef.current?.focus()
  }, [input, pickingReference, setInput, inputRef])

  const openReferencePicker = () => {
    setPickingReference(true)
    setCommandFilter("")
    setSelectedCommandIndex(0)
    setShowCommands(true)
  }

  return {
    showCommands,
    setShowCommands,
    filteredCommands,
    groupedCommands,
    selectedCommandIndex,
    setSelectedCommandIndex,
    insertCommand,
    openReferencePicker,
  }
}

export function useChatSkillsAndKeyboard(params: {
  config?: Partial<AIChatConfig>
  lowStock: AIChatPanelProps["lowStock"]
  personal: ReturnType<typeof usePersonalInstructions>
  skillDraft: ReturnType<typeof useChatSkillDraft>
  input: string
  setInput: (value: SetStateAction<string>) => void
  attachmentFilesCount: number
  pending: boolean
  inputRef: RefObject<HTMLTextAreaElement | null>
  skillsRef: RefObject<HTMLDivElement | null>
  attachmentRef: RefObject<HTMLElement | null>
  importFilesRef: RefObject<HTMLElement | null>
  atCommands: ReturnType<typeof useChatAtCommands>
  onSend: () => void
}) {
  const { t } = useTranslation()
  const {
    config, lowStock, personal, skillDraft, input, setInput, attachmentFilesCount,
    pending, inputRef, skillsRef, attachmentRef, importFilesRef, atCommands, onSend,
  } = params

  const [openTools, setOpenTools] = useState<"files" | "skills" | null>(null)
  const [composerCaret, setComposerCaret] = useState(0)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [skillQuery, setSkillQuery] = useState("")
  const [activeSkillId, setActiveSkillId] = useState("draft")
  const pendingCaret = useRef<number | null>(null)

  const catalog = new Map<string, ComposerSkill>()
  for (const skill of [...buildBuiltInChatSkills(t), ...(config?.skills ?? [])]) {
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
  const threshold = stock && stockThreshold(stock.threshold)
  const incompatible = stock && (selectedSkills.length !== 1 || Boolean(input.trim()) || attachmentFilesCount > 0)
  const blocked = unavailable || Boolean(incompatible) || (stock != null && threshold === undefined)

  const slashSignature = `${input}:${composerCaret}`
  const slash = dismissedSlash === slashSignature ? null : slashSkillToken(input, composerCaret)
  const showSkills = openTools === "skills" || slash !== null
  const showFiles = openTools === "files" && slash === null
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
  }, [input, inputRef])

  const openTool = (tool: "skills" | "attach" | "import" | null) => {
    if (slash) setDismissedSlash(slashSignature)
    setSkillQuery("")
    atCommands.setShowCommands(false)
    setOpenTools(tool === "skills" || !tool ? tool : "files")
    requestAnimationFrame(() => {
      if (tool === "skills") skillsRef.current?.querySelector("input")?.focus()
      else if (tool) (tool === "attach" ? attachmentRef : importFilesRef).current?.querySelector("button")?.focus()
      else inputRef.current?.focus()
    })
  }

  const openFilesPanel = () => {
    if (slash) setDismissedSlash(slashSignature)
    setOpenTools("files")
  }

  const onSkillSearch = (value: string) => {
    if (slash) {
      setInput(input.slice(0, slash.start) + input.slice(slash.end))
      setComposerCaret(slash.start)
      setOpenTools("skills")
    }
    setSkillQuery(value)
  }

  const handleKeyDown = (e: KeyboardEvent) => {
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
    if (atCommands.showCommands && atCommands.filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        atCommands.setSelectedCommandIndex((prev) => (prev < atCommands.filteredCommands.length - 1 ? prev + 1 : 0))
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        atCommands.setSelectedCommandIndex((prev) => (prev > 0 ? prev - 1 : atCommands.filteredCommands.length - 1))
      } else if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault()
        atCommands.insertCommand(atCommands.filteredCommands[atCommands.selectedCommandIndex])
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        atCommands.setShowCommands(false)
      }
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      onSend()
    }
  }

  return {
    skills,
    selectedSkills,
    unavailable,
    stock,
    threshold,
    incompatible,
    blocked,
    slash,
    showSkills,
    showFiles,
    filter,
    matchingSkills,
    focusedSkillId,
    skillQuery,
    setComposerCaret,
    setActiveSkillId,
    removeSkill,
    toggleSkill,
    openTool,
    openFilesPanel,
    onSkillSearch,
    handleKeyDown,
  }
}
