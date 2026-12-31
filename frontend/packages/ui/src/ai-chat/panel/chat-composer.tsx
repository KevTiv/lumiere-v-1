"use client"

import type { KeyboardEvent, ReactNode, RefObject } from "react"
import {
  AtSign,
  BookOpen,
  Building2,
  CheckSquare,
  Command,
  Files,
  Layers3,
  Loader2,
  Paperclip,
  Send,
  Square,
  User,
  Wrench,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { AIChatConfig, AtCommand } from "@/lib/ai-chat-types"
import { useTranslation } from "@lumiere/i18n"
import { CHAT_FILE_ACCEPT, CHAT_FILE_LIMIT, isChatAttachmentFile } from "@lumiere/erp-shared/ai-chat-attachments"
import { Input } from "../../components/input"
import { FileUploadField } from "../../components/file-upload-field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "../../components/select"
import { OutputSelector } from "../chat-output-controls"
import type { ChatOutputFormat } from "../../lib/chat-outputs"
import { safeGuideHref } from "../../lib/assistant-guide-types"
import { ActionSkillList, SelectedSkills } from "../action-skill-list"
import { ComposerAddMenu } from "../composer-add-menu"
import type { ComposerSkill, LowStockChoice, useChatSkillDraft, usePersonalInstructions } from "../use-chat-skills"
import type { slashSkillToken } from "../../lib/chat-skill-search"
import { categoryColors } from "./types"
import { ChatFileNames, ChatScopeChip, iconMap } from "./chat-panel-helpers"

export interface ChatComposerProps {
  readOnly: boolean
  archived?: boolean
  config?: Partial<AIChatConfig>
  input: string
  setInput: (value: string) => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  setComposerCaret: (pos: number) => void
  handleKeyDown: (e: KeyboardEvent) => void
  slash: ReturnType<typeof slashSkillToken>
  showCommands: boolean
  commands: readonly AtCommand[]
  filteredCommands: readonly AtCommand[]
  groupedCommands: Record<string, AtCommand[]>
  selectedCommandIndex: number
  insertCommand: (cmd: AtCommand) => void
  onOpenReferencePicker: () => void
  skillsRef: RefObject<HTMLDivElement | null>
  skillsId: string
  showSkills: boolean
  skills: readonly ComposerSkill[]
  selectedSkills: readonly ComposerSkill[]
  focusedSkillId: string | undefined
  matchingSkillIds: string[] | undefined
  pending: boolean
  toggleSkill: (id: string) => void
  removeSkill: (id: string) => void
  setActiveSkillId: (id: string) => void
  skillQuery: string
  onSkillSearch: (value: string) => void
  personal: ReturnType<typeof usePersonalInstructions>
  openTool: (tool: "skills" | "attach" | "import" | null) => void
  showWorkbench?: boolean
  filesId: string
  showFiles: boolean
  enableChatAttachments: boolean
  attachmentRef: RefObject<HTMLElement | null>
  attachmentHeadingId: string
  attachmentFiles: File[]
  attachmentError: string | null
  setAttachmentError: (err: string | null) => void
  onUpdateAttachmentFiles: (files: File[]) => void
  isLoading: boolean
  importFilesRef: RefObject<HTMLElement | null>
  importHeadingId: string
  importFileNames?: readonly string[]
  fileImportEnabled: boolean
  fileImportBusy: boolean
  fileImportError?: string
  onImportFiles: (files: File[]) => void
  composerContext?: ReactNode
  moduleLabel?: string
  activeViewLabel?: string
  importCompanyLabel?: string
  selectionSummary: string | null
  onClearSelection?: () => void
  focusedFileNames?: readonly string[]
  onClearImportFocus?: () => void
  unavailable: boolean
  stock: LowStockChoice | undefined
  threshold: number | undefined
  incompatible: boolean | undefined
  skillDraft: ReturnType<typeof useChatSkillDraft>
  onPrepareWorkflow?: (draft: string) => void
  canRequestOutput: boolean
  outputFormat: ChatOutputFormat
  setOutputFormat: (format: ChatOutputFormat) => void
  historyLoading?: boolean
  canStopReply: boolean
  stopping: boolean
  onStop: () => void
  onSend: () => void
  blocked: boolean
  agentOptions?: readonly { value: string; label: string }[]
  selectedAgent?: string
  onAgentChange?: (value: string) => void
  contextOptions?: readonly { value: string; label: string; group: string }[]
  selectedContext?: string
  onContextChange?: (value: string) => void
}

export function ChatComposer({
  readOnly,
  archived,
  config,
  input,
  setInput,
  inputRef,
  setComposerCaret,
  handleKeyDown,
  slash,
  showCommands,
  commands,
  filteredCommands,
  groupedCommands,
  selectedCommandIndex,
  insertCommand,
  onOpenReferencePicker,
  skillsRef,
  skillsId,
  showSkills,
  skills,
  selectedSkills,
  focusedSkillId,
  matchingSkillIds,
  pending,
  toggleSkill,
  removeSkill,
  setActiveSkillId,
  skillQuery,
  onSkillSearch,
  personal,
  openTool,
  showWorkbench,
  filesId,
  showFiles,
  enableChatAttachments,
  attachmentRef,
  attachmentHeadingId,
  attachmentFiles,
  attachmentError,
  setAttachmentError,
  onUpdateAttachmentFiles,
  isLoading,
  importFilesRef,
  importHeadingId,
  importFileNames,
  fileImportEnabled,
  fileImportBusy,
  fileImportError,
  onImportFiles,
  composerContext,
  moduleLabel,
  activeViewLabel,
  importCompanyLabel,
  selectionSummary,
  onClearSelection,
  focusedFileNames,
  onClearImportFocus,
  unavailable,
  stock,
  threshold,
  incompatible,
  skillDraft,
  onPrepareWorkflow,
  canRequestOutput,
  outputFormat,
  setOutputFormat,
  historyLoading,
  canStopReply,
  stopping,
  onStop,
  onSend,
  blocked,
  agentOptions,
  selectedAgent,
  onAgentChange,
  contextOptions,
  selectedContext,
  onContextChange,
}: ChatComposerProps) {
  const { t } = useTranslation()

  if (readOnly) {
    return archived ? (
      <p className="shrink-0 border-t px-4 py-3 text-sm text-muted-foreground">
        {t("aiChat.history.restoreToContinue", { defaultValue: "Restore this conversation to continue." })}
      </p>
    ) : null
  }

  return (
    <div className="relative flex max-h-[55%] shrink-0 flex-col pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
      {!slash && showCommands && filteredCommands.length > 0 && (
        <div className="absolute bottom-full left-4 right-4 z-20 mb-2 overflow-auto rounded-(--panel-radius) border border-border bg-popover p-1 shadow-lg max-h-[240px]">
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
 <div className="px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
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
                        globalIndex === selectedCommandIndex ? "bg-accent text-accent-foreground" : "hover:bg-muted/50",
                      )}
                    >
                      <div className={cn("w-5 h-5 rounded flex items-center justify-center border text-[11px]", categoryColors[cmd.category])}>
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
          {showSkills && (
            <ActionSkillList
              className="mb-3"
              items={skills.map(skill => ({ ...skill, icon: iconMap[skill.icon ?? ""] ?? <Wrench className="size-4" /> }))}
              selectedIds={selectedSkills.map(skill => skill.id)}
              activeId={focusedSkillId}
              matchingIds={matchingSkillIds}
              disabled={pending}
              onToggle={toggleSkill}
              onActiveChange={setActiveSkillId}
              query={slash?.query ?? skillQuery}
              personal={personal}
              onClose={() => openTool(null)}
              onSearch={onSkillSearch}
            />
          )}
          {showWorkbench ? (
            <a href="/ai-harness" target="_blank" rel="noreferrer" className="mb-3 inline-block text-xs text-primary hover:underline">
              {t("aiHarness.title")}
            </a>
          ) : null}
        </div>
        {config?.enableFileUpload || enableChatAttachments ? (
          <div id={filesId} hidden={!showFiles} className="mb-(--section-gap) max-h-[30dvh] space-y-3 overflow-y-auto rounded-(--panel-radius) border bg-card p-(--panel-padding)">
            {enableChatAttachments ? (
              <section ref={attachmentRef} aria-labelledby={attachmentHeadingId} className="space-y-2">
                <h3 id={attachmentHeadingId} className="text-sm font-semibold">{t("aiChat.attachments.title", { defaultValue: "Question attachments" })}</h3>
                <p className="text-xs text-muted-foreground">{t("aiChat.attachments.help")}</p>
                {attachmentFiles.length === 0 ? <p className="text-xs text-muted-foreground">{t("aiChat.attachments.empty", { defaultValue: "No files attached to this question." })}</p> : null}
                <FileUploadField
                  multiple
                  accept={CHAT_FILE_ACCEPT}
                  data-testid="erp-ai-chat-context-file-input"
                  chooseTestId="erp-ai-chat-attach-context"
                  disabled={isLoading}
                  chooseLabel={t("aiChat.attachments.choose")}
                  files={attachmentFiles.map((file, index) => ({ id: String(index), name: file.name, size: file.size }))}
                  onRemove={(id) => {
                    setAttachmentError(null)
                    onUpdateAttachmentFiles(attachmentFiles.filter((_, index) => String(index) !== id))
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
                    onUpdateAttachmentFiles(next)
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
                  onSelect={onImportFiles}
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
          {stock && !unavailable && (
            <div className="space-y-1 px-2 py-1 text-xs">
              <label className="flex items-center justify-between gap-2">
                {t("aiChat.deck.stockThreshold")}
                <Input
                  type="number"
                  min={0}
                  step="any"
                  value={stock.threshold}
                  disabled={pending}
                  className="max-w-28"
                  placeholder="0"
                  aria-invalid={Boolean(stock.threshold) && threshold === undefined}
                  onChange={event => skillDraft.replace(selectedSkills.map(item => item === stock ? { ...stock, threshold: event.target.value } : item))}
                />
              </label>
              {incompatible && <p role="alert" className="text-destructive">{t("aiChat.deck.stockStandalone")}</p>}
            </div>
          )}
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
              onReference={commands.length ? onOpenReferencePicker : undefined}
            />
            {canRequestOutput ? (
              <OutputSelector format={outputFormat} onChange={setOutputFormat} disabled={pending || Boolean(historyLoading)} />
            ) : (
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span><kbd className="rounded bg-muted px-1 py-0.5">/</kbd> {t("aiChat.deck.skills")}</span>
                <span><kbd className="rounded bg-muted px-1 py-0.5">@</kbd> {t("aiChat.hints.cmds")}</span>
              </span>
            )}
            {canStopReply || stopping ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                data-testid="erp-ai-chat-stop"
                className="size-9 shrink-0 rounded-(--panel-radius) pointer-coarse:size-11"
                disabled={stopping}
                aria-label={t("aiChat.progress.stop", { defaultValue: "Stop reply" })}
                title={t("aiChat.progress.stop", { defaultValue: "Stop reply" })}
                onClick={onStop}
              >
                <Square className="size-3.5 fill-current" aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="button"
                size="icon"
                data-testid="erp-ai-chat-send"
                onClick={onSend}
                disabled={(!input.trim() && selectedSkills.length === 0) || pending || blocked || historyLoading || slash !== null}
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
                <SelectTrigger data-testid="erp-ai-chat-agent" className="max-w-[12rem] border-transparent bg-transparent text-xs" aria-label="AI agent">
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
              <Select value={String(selectedContext ?? contextOptions[0]?.value ?? "")} onValueChange={onContextChange}>
                <SelectTrigger data-testid="erp-ai-chat-context" className="max-w-[10rem] border-transparent bg-transparent text-xs" aria-label={t("aiChat.workspace.contextSelect", { defaultValue: "Assistant context" })}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from(new Set(contextOptions.map((option) => option.group))).map((group) => (
                    <SelectGroup key={group}>
                      <SelectLabel>{group}</SelectLabel>
                      {contextOptions.filter((option) => option.group === group).map((option) => (
                        <SelectItem key={option.value} value={String(option.value)}>{option.label}</SelectItem>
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
            <Wrench className="size-4 text-muted-foreground" aria-hidden="true" />
            {t("aiChat.deck.cards")}
            {selectedSkills.length ? <span>{selectedSkills.length}</span> : null}
          </Button>
          {config?.guideLibraryHref && safeGuideHref(config.guideLibraryHref) ? (
            <a href={safeGuideHref(config.guideLibraryHref)} className="flex min-h-8 items-center gap-2 text-xs text-primary hover:underline pointer-coarse:min-h-11">
              <BookOpen className="size-3.5" aria-hidden="true" />
              {t("aiChat.guide.library", { defaultValue: "Saved guides" })}
            </a>
          ) : null}
        </div>
      </div>
    </div>
  )
}
