"use client"

import { useState, useRef, useEffect, useCallback, useId } from "react"
import { ArrowDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { defaultAtCommands, type ChatMessageSourceRef } from "@/lib/ai-chat-types"
import { useTranslation } from "@lumiere/i18n"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/alert-dialog"
import { Dialog, DialogTitle } from "../components/dialog"
import { ErpModalBody, ErpModalContent } from "../components/erp-modal"
import type { ChatOutputFormat } from "../lib/chat-outputs"
import type { OpenGuideRequest } from "../lib/assistant-guide-types"
import { WorkspaceToolSurface } from "../pages/workspace-tool-surface"
import type { NativeActionPresentation } from "./ai-native-action-card"
import { useChatSkillDraft, usePersonalInstructions } from "./use-chat-skills"
import {
  projectedMessages,
  selectionSummaryFromContext,
  type AIChatHistory,
  type AIChatPanelProps,
  type ChatTurnProjection,
  type LocalChatMessage,
} from "./panel/types"
import { ChatContextDetails, ChatReplyProgress, ChatThreadAlerts } from "./panel/chat-panel-helpers"
import { ChatPanelHeader } from "./panel/chat-panel-header"
import { ChatEmptyState, ChatMessageItem } from "./panel/chat-message-item"
import { ChatComposer } from "./panel/chat-composer"
import { useChatDraftHandlers, useChatSend } from "./panel/use-chat-send"
import {
  useChatAtCommands,
  useChatFileAndDragState,
  useChatScrollAndFocus,
  useChatSkillsAndKeyboard,
} from "./panel/use-chat-panel-state"

export type { AIChatHistory, ChatTurnProjection }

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
  renderImportReviewBrief,
  importCompanyLabel,
  importFileNames,
  importFocusedFileNames,
  onClearImportFocus,
  showWorkbench,
  importScopeKey,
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
  const readOnly = Boolean(history?.archived || history?.unavailable)
  const [composerConfirmation, setComposerConfirmation] = useState<"new" | "discard" | null>(null)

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
  const [contextVisible, setContextVisible] = useState(true)
  const contextId = useId()
  const skillsId = useId()
  const filesId = useId()
  const historyId = useId()
  const attachmentHeadingId = useId()
  const importHeadingId = useId()
  const importFilesRef = useRef<HTMLElement>(null)
  const attachmentRef = useRef<HTMLElement>(null)
  const skillsRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const historyRef = useRef<HTMLElement>(null)
  const historyToggleRef = useRef<HTMLButtonElement>(null)
  const lastComposerRequest = useRef<string | null>(null)
  const sendAttempt = useRef<object | null>(null)
  const openFilesOnDropRef = useRef<() => void>(() => undefined)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const [isLoading, setIsLoading] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [outputFormat, setOutputFormat] = useState<ChatOutputFormat>("answer")
  const [guideError, setGuideError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [citeStatus, setCiteStatus] = useState<Record<string, "pending" | "done" | "error">>({})

  const fileImportEnabled = config?.enableFileUpload === true && onImportFiles != null && !readOnly
  const fileScope = JSON.stringify([importScopeKey, context?.currentUser, context?.companyId, fileImportEnabled, enableChatAttachments])

  const fileState = useChatFileAndDragState({
    fileScope,
    fileImportEnabled,
    enableChatAttachments,
    enableFileUpload: Boolean(config?.enableFileUpload),
    onImportFiles,
    input,
    active,
    sendAttempt,
    setIsLoading,
    onOpenFilesForDrop: () => openFilesOnDropRef.current(),
  })

  const commands = config?.commands || defaultAtCommands
  const selectionSummary = selectionSummaryFromContext(context)
  const pending = isLoading || Boolean(sendPending || turnProjection?.settled === false)
  const canStopReply = pending && Boolean(onStopReply)
  const historyOpen = Boolean(history?.open && !modal)
  const showContext = !docked && !modal && !history?.open && contextVisible

  const atCommands = useChatAtCommands({ input, setInput, commands, inputRef })
  const sendRef = useRef<() => void>(() => undefined)

  const skillState = useChatSkillsAndKeyboard({
    config,
    lowStock,
    personal,
    skillDraft,
    input,
    setInput,
    attachmentFilesCount: fileState.attachmentFiles.length,
    pending,
    inputRef,
    skillsRef,
    attachmentRef,
    importFilesRef,
    atCommands,
    onSend: () => sendRef.current(),
  })
  openFilesOnDropRef.current = skillState.openFilesPanel

  const canRequestOutput = Boolean(!skillState.stock && allowOutputRequests && config?.onOpenGuide && context?.companyId && !selectedAgent?.startsWith("local:") && (onSendMessage))
  useEffect(() => { setOutputFormat("answer") }, [conversationKey, context?.companyId, canRequestOutput])
  useEffect(() => {
    if (skillState.showFiles && (fileState.fileImportBusy || fileState.fileImportError)) {
      importFilesRef.current?.querySelector('[role="status"], [role="alert"]')?.scrollIntoView?.({ block: "nearest" })
    }
  }, [skillState.showFiles, fileState.fileImportBusy, fileState.fileImportError])

  const activeContext = contextOptions?.find(option => option.value === selectedContext) ?? contextOptions?.[0]
  const moduleLabel = activeContext?.value === "current"
    ? context?.activeView ?? activeContext.label
    : activeContext?.label ?? context?.activeView ?? context?.module
  const activeViewLabel = context?.activeTab?.replaceAll(/[-_]/g, " ")
  const focusedFileNames = importFocusedFileNames?.length ? importFocusedFileNames : undefined

  useEffect(() => {
    if (readOnly || !composerRequest || composerRequest.id === lastComposerRequest.current) return
    lastComposerRequest.current = composerRequest.id
    onComposerRequestApplied?.(composerRequest.id)
    setInput((current) => current.trim() ? `${current}\n\n${composerRequest.text}` : composerRequest.text)
    inputRef.current?.focus()
  }, [composerRequest, onComposerRequestApplied, readOnly, setInput])

  const scrollState = useChatScrollAndFocus({
    open, docked, managedPlacement, historyOpen, readOnly, conversationKey,
    history, initialMessages, localMessages, turnProjection,
    inputRef, historyRef, historyToggleRef,
  })

  const handleSend = useChatSend({
    input, setInput, hasExternalDraft: Boolean(draft), readOnly, historyLoading: history?.loading,
    isLoading, setIsLoading, sendPending, sendAttempt, slashActive: Boolean(skillState.slash),
    blocked: skillState.blocked, stock: skillState.stock, threshold: skillState.threshold,
    selectedSkills: skillState.selectedSkills, skillDraft, lowStock, onSendMessage,
    messages, canRequestOutput, outputFormat, setOutputFormat, context, conversationKey,
    attachmentFiles: fileState.attachmentFiles, fileScope, currentFileScope: fileState.currentFileScope,
    active, atBottom: scrollState.atBottom, setMessages, setSendError, setEarlierContextUnavailable,
    setShowJumpToLatest: scrollState.setShowJumpToLatest, setStopping,
    setAttachmentDraft: fileState.setAttachmentDraft,
  })
  sendRef.current = () => { void handleSend() }

  const handleCopy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const handleUseAnswerInForm = (text: string) => {
    window.dispatchEvent(new CustomEvent("lumiere:ai-form-fill-prompt", { detail: { text } }))
  }

  const { handleApproveDraft, handleRejectDraft, handleUpdateDraft, handleRefreshDraft } = useChatDraftHandlers({
    config, active, setMessages,
  })

  const handleCiteSource = useCallback(
    async (messageId: string, sourceKey: string, source: ChatMessageSourceRef) => {
      if (!config?.onCiteSource || citeStatus[sourceKey] === "pending" || citeStatus[sourceKey] === "done") return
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
  const inFlightId = (turnProjection?.settled === false ? turnProjection.id : null)
  const hasDraft = Boolean(input.trim() || fileState.attachmentFiles.length || skillState.selectedSkills.length || focusedFileNames?.length)
  const canDiscard = hasDraft && !readOnly && !pending && !fileState.fileImportBusy
  // Saved threads keep their text and skill choices; staged local files don't
  // survive a thread switch and are never carried to the new conversation.
  const startNewChat = () => {
    if (fileState.fileImportBusy) return
    if (fileState.attachmentFiles.length || (!history?.title && canDiscard))
      setComposerConfirmation("new")
    else history?.onNewChat?.()
  }
  const discardComposer = () => {
    setInput("")
    fileState.setAttachmentDraft({ scope: fileScope, files: [] })
    fileState.setAttachmentError(null)
    skillDraft.replace([])
    skillState.openTool(null)
    setOutputFormat("answer")
    setSendError(null)
    onClearImportFocus?.()
    history?.onDiscardContext?.()
  }
  const startingFromSaved = composerConfirmation === "new" && Boolean(history?.title)
  const contextDetails = (
    <ChatContextDetails
      moduleLabel={moduleLabel}
      importCompanyLabel={importCompanyLabel}
      selectionSummary={selectionSummary}
      enableFileUpload={Boolean(config?.enableFileUpload)}
      importFileNames={importFileNames}
      selectedSkills={skillState.selectedSkills}
    />
  )

  const panel = (
    <section
      data-testid="erp-ai-chat-panel"
      data-mode={docked ? "side" : "full"}
      {...fileState.dragHandlers}
      aria-label={managedPlacement ? undefined : panelTitle}
      className={cn(
        "@container/chat-workspace relative z-50 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground",
        managedPlacement ? "h-full w-full" : docked
          ? "fixed inset-0 h-dvh w-full lg:relative lg:inset-auto lg:h-full lg:w-[360px] lg:shrink-0 lg:bg-transparent xl:w-[380px] 2xl:w-[420px]"
          : modal ? "h-full w-full" : "fixed inset-0 h-dvh w-full",
      )}
    >
      {fileState.draggingFiles ? <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-(--panel-radius) border-2 border-dashed border-primary bg-background/95 p-6 text-center text-sm" role="status">{t("aiChat.import.dropFiles", { defaultValue: "Drop CSV or XLSX files to attach them" })}</div> : null}
      <ChatPanelHeader
        title={panelTitle}
        docked={docked}
        modal={modal}
        history={history?.onNewChat ? { ...history, onNewChat: startNewChat } : history}
        historyOpen={historyOpen}
        historyId={historyId}
        historyToggleRef={historyToggleRef}
        contextTitle={contextTitle}
        contextId={contextId}
        showContext={showContext}
        onToggleContext={() => setContextVisible(visible => !visible)}
        contextDetails={contextDetails}
        dockLabel={dockLabel}
        onDockToggle={onDockToggle}
        onFocusInput={() => inputRef.current?.focus()}
        onClose={onClose}
      />

      <div className="flex min-h-0 flex-1">
        {history ? (
          <aside id={historyId} ref={historyRef} aria-label={t("aiChat.history.title", { defaultValue: "History" })}
            className={cn("min-h-0 min-w-0 bg-muted/20", historyOpen
              ? "w-full @min-[58rem]/chat-workspace:w-72 @min-[58rem]/chat-workspace:shrink-0 @min-[58rem]/chat-workspace:border-r"
              : "hidden")}>
            {historyOpen ? history.content : null}
          </aside>
        ) : null}
        <div className={cn("relative min-h-0 min-w-0 flex-1 flex-col", historyOpen ? "hidden @min-[58rem]/chat-workspace:flex" : "flex")}>
          {history?.title || history?.actions ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-(--panel-padding) py-2">
              <h3 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{history.title}</h3>
              {!historyOpen ? history.actions : null}
            </div>
          ) : null}
          <ScrollArea className="min-h-0 flex-1 overflow-hidden [&_[data-slot=scroll-area-viewport]]:scroll-py-12" ref={scrollState.scrollRef} onScrollCapture={event => {
            const target = event.target
            if (target instanceof HTMLElement && target.dataset.slot === "scroll-area-viewport") {
              scrollState.atBottom.current = target.scrollHeight - target.scrollTop - target.clientHeight < 80
              scrollState.setShowJumpToLatest(!scrollState.atBottom.current)
            }
          }}>
            <div className="mx-auto w-full max-w-[768px] px-(--panel-padding) py-(--group-gap) @min-[40rem]/chat-workspace:px-(--group-gap)">
              <ChatThreadAlerts
                sendError={sendError}
                turnProjection={turnProjection}
                guideError={guideError}
                historySaveFailed={historySaveFailed}
                earlierContextUnavailable={earlierContextUnavailable}
                history={history}
                onLoadOlder={() => { void scrollState.loadOlder() }}
                onResetToLatest={scrollState.resetToLatest}
              />
              {!history?.unavailable && importTaskContent ? <div className="mb-(--group-gap) space-y-3" data-testid="erp-ai-chat-import-tasks">{importTaskContent}</div> : null}
              {messages.length === 0 && !pending ? (
                history?.loading || history?.error || readOnly ? null : (
                  <ChatEmptyState
                    docked={docked}
                    context={context}
                    welcomeMessage={config?.welcomeMessage}
                    onSelectStarter={(prompt) => {
                      setInput((current) => current.trim() ? `${current}\n\n${prompt}` : prompt)
                      inputRef.current?.focus()
                    }}
                  />
                )
              ) : (
                <div className="space-y-(--group-gap) pb-2">
                  {messages.map((message) => (
                    <ChatMessageItem
                      key={message.id}
                      message={message}
                      messages={messages}
                      open={open}
                      readOnly={readOnly}
                      inFlightId={inFlightId}
                      anchorMessageId={history?.anchorMessageId}
                      config={config}
                      context={context}
                      canOpenSkillSetup={canOpenSkillSetup}
                      enableChatAttachments={enableChatAttachments}
                      attachmentFilesCount={fileState.attachmentFiles.length}
                      filesId={filesId}
                      isLoading={isLoading}
                      sendPending={sendPending}
                      historyLoading={history?.loading}
                      canRetry={Boolean(onSendMessage)}
                      onOpenFiles={() => { skillState.openFilesPanel(); inputRef.current?.focus() }}
                      onRetryQuestion={(retry) => { void handleSend(retry) }}
                      onOpenSavedImports={onOpenSavedImports}
                      renderImportTask={renderImportTask}
                      renderImportReviewBrief={renderImportReviewBrief}
                      renderCitation={renderCitation}
                      renderMessageActions={renderMessageActions}
                      onOpenGuide={handleOpenGuide}
                      dismissedAnchorMessages={dismissedAnchorMessages}
                      onDismissAnchorMessage={(id) => setDismissedAnchorMessages(prev => new Set(prev).add(id))}
                      citeStatus={citeStatus}
                      onCiteSource={(messageId, sourceKey, src) => { void handleCiteSource(messageId, sourceKey, src) }}
                      onApproveDraft={handleApproveDraft}
                      onRejectDraft={handleRejectDraft}
                      onUpdateDraft={handleUpdateDraft}
                      onRefreshDraft={handleRefreshDraft}
                      nativePresentation={nativePresentation}
                      setNativePresentation={setNativePresentation}
                      copiedId={copiedId}
                      onCopy={(text, id) => { void handleCopy(text, id) }}
                      onUseAnswerInForm={handleUseAnswerInForm}
                    />
                  ))}
                  {pending && <ChatReplyProgress progress={turnProgress} stopping={stopping} />}
                </div>
              )}
            </div>
          </ScrollArea>
          {scrollState.showJumpToLatest && !historyOpen ? (
            <div className="pointer-events-none relative -mt-10 mb-1 flex h-9 shrink-0 justify-center">
              <Button type="button" variant="outline" size="sm" className="pointer-events-auto gap-1.5 bg-background" onClick={scrollState.jumpToLatest}>
                <ArrowDown className="size-3.5" aria-hidden="true" />
                {t("aiChat.progress.jumpToLatest", { defaultValue: "Jump to latest" })}
              </Button>
            </div>
          ) : null}
          <ChatComposer
            readOnly={readOnly}
            archived={history?.archived}
            config={config}
            input={input}
            setInput={setInput}
            inputRef={inputRef}
            setComposerCaret={skillState.setComposerCaret}
            handleKeyDown={skillState.handleKeyDown}
            slash={skillState.slash}
            showCommands={atCommands.showCommands}
            commands={commands}
            filteredCommands={atCommands.filteredCommands}
            groupedCommands={atCommands.groupedCommands}
            selectedCommandIndex={atCommands.selectedCommandIndex}
            insertCommand={atCommands.insertCommand}
            onOpenReferencePicker={() => { skillState.openTool(null); atCommands.openReferencePicker() }}
            skillsRef={skillsRef}
            skillsId={skillsId}
            showSkills={skillState.showSkills}
            skills={skillState.skills}
            selectedSkills={skillState.selectedSkills}
            focusedSkillId={skillState.focusedSkillId}
            matchingSkillIds={skillState.filter ? skillState.matchingSkills.map(skill => skill.id) : undefined}
            pending={pending}
            toggleSkill={skillState.toggleSkill}
            removeSkill={skillState.removeSkill}
            setActiveSkillId={skillState.setActiveSkillId}
            skillQuery={skillState.skillQuery}
            onSkillSearch={skillState.onSkillSearch}
            personal={personal}
            openTool={skillState.openTool}
            showWorkbench={showWorkbench}
            filesId={filesId}
            showFiles={skillState.showFiles}
            enableChatAttachments={enableChatAttachments}
            attachmentRef={attachmentRef}
            attachmentHeadingId={attachmentHeadingId}
            attachmentFiles={fileState.attachmentFiles}
            attachmentError={fileState.attachmentError}
            setAttachmentError={fileState.setAttachmentError}
            onUpdateAttachmentFiles={(files) => fileState.setAttachmentDraft({ scope: fileScope, files })}
            isLoading={isLoading}
            importFilesRef={importFilesRef}
            importHeadingId={importHeadingId}
            importFileNames={importFileNames}
            fileImportEnabled={fileImportEnabled}
            fileImportBusy={fileState.fileImportBusy}
            fileImportError={fileState.fileImportError}
            onImportFiles={(files) => { void fileState.handleImportFiles(files) }}
            composerContext={<>
              {composerContext}
              {history?.onNewChat && canDiscard ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setComposerConfirmation("discard")}>
                  {t("aiChat.history.discardDraft")}
                </Button>
              ) : null}
            </>}
            moduleLabel={moduleLabel}
            activeViewLabel={activeViewLabel}
            importCompanyLabel={importCompanyLabel}
            selectionSummary={selectionSummary}
            onClearSelection={onClearSelection}
            focusedFileNames={focusedFileNames}
            onClearImportFocus={onClearImportFocus}
            unavailable={skillState.unavailable}
            stock={skillState.stock}
            threshold={skillState.threshold}
            incompatible={skillState.incompatible}
            skillDraft={skillDraft}
            onPrepareWorkflow={onPrepareWorkflow}
            canRequestOutput={canRequestOutput}
            outputFormat={outputFormat}
            setOutputFormat={setOutputFormat}
            historyLoading={history?.loading}
            canStopReply={canStopReply}
            stopping={stopping}
            onStop={() => { setStopping(true); onStopReply?.(); inputRef.current?.focus() }}
            onSend={() => { void handleSend() }}
            blocked={skillState.blocked}
            agentOptions={agentOptions}
            selectedAgent={selectedAgent}
            onAgentChange={onAgentChange}
            contextOptions={contextOptions}
            selectedContext={selectedContext}
            onContextChange={onContextChange}
          />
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
      <AlertDialog open={composerConfirmation !== null} onOpenChange={next => { if (!next) setComposerConfirmation(null) }}>
        <AlertDialogContent finalFocus={() => inputRef.current}>
          <AlertDialogHeader>
            <AlertDialogTitle>{startingFromSaved ? t("aiChat.history.confirmNewChat") : t("aiChat.history.confirmDiscardDraft")}</AlertDialogTitle>
            <AlertDialogDescription>{startingFromSaved ? t("aiChat.history.newChatDraftDescription") : t("aiChat.history.discardDraftDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={fileState.fileImportBusy || (!startingFromSaved && pending)}
              onClick={() => {
                if (!composerConfirmation) return
                if (!startingFromSaved) discardComposer()
                setComposerConfirmation(null)
                if (composerConfirmation === "new") history?.onNewChat?.()
              }}>{startingFromSaved ? t("aiChat.history.newChat") : t("aiChat.history.discardDraft")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
