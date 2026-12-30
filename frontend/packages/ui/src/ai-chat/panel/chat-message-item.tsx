"use client"

import { Fragment, type Dispatch, type ReactNode, type SetStateAction } from "react"
import { Check, ChevronRight, Copy } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import { cn } from "@/lib/utils"
import { isWithheldAnswerNotice } from "@lumiere/erp-shared/ai-withheld-notice"
import { workspaceStyles } from "../../lib/workspace-styles"
import { Button } from "@/components/ui/button"
import type { AIChatConfig, ChatActionDraftPayload, ChatContext, ChatMessage, ChatMessageSourceRef } from "@/lib/ai-chat-types"
import { useTranslation } from "@lumiere/i18n"
import { AiActionDraftCard } from "../ai-action-draft-card"
import { AiNativeActionCard, type NativeActionPresentation } from "../ai-native-action-card"
import { OutputCards } from "../chat-output-controls"
import { chatOutputs } from "../../lib/chat-outputs"
import { ImportTaskStatusCard } from "../import-task-status-card"
import type { OpenGuideRequest } from "../../lib/assistant-guide-types"
import { followUpAnchorLabels } from "../../lib/follow-up-anchors"
import { assistantStarterIds, assistantStarters } from "../assistant-starters"
import { ChatAnswerMarkdown } from "../chat-answer-markdown"
import type { LocalChatMessage } from "./types"
import { ChatFileNames, iconMap } from "./chat-panel-helpers"

export function ChatEmptyState({
  docked,
  context,
  welcomeMessage,
  onSelectStarter,
}: {
  docked: boolean
  context?: ChatContext
  welcomeMessage?: string
  onSelectStarter: (prompt: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className={cn("flex flex-col justify-center", docked ? "py-8" : "min-h-[48vh] py-12")}>
      <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <span className="inline-block size-1.5 rounded-full bg-primary" aria-hidden="true" />
        {context?.activeView ?? "Your organization"}
      </div>
      <h3 className={docked ? "text-base font-semibold leading-6 tracking-tight text-foreground" : workspaceStyles.pageTitle}>
        What would you like to work on?
      </h3>
      <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
        {welcomeMessage || t("aiChat.emptyState.welcome")}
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
                onClick={() => onSelectStarter(prompt)}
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
  )
}

export interface ChatMessageItemProps {
  message: LocalChatMessage
  messages: readonly LocalChatMessage[]
  open: boolean
  readOnly: boolean
  inFlightId: string | null
  anchorMessageId?: string
  config?: Partial<AIChatConfig>
  context?: ChatContext
  canOpenSkillSetup: boolean
  enableChatAttachments: boolean
  attachmentFilesCount: number
  filesId: string
  isLoading: boolean
  sendPending?: boolean
  historyLoading?: boolean
  canRetry: boolean
  onOpenFiles: () => void
  onRetryQuestion: (retry: { turnId: string; question: string }) => void
  onOpenSavedImports?: () => void
  renderImportTask?: (taskId: string) => ReactNode
  renderImportReviewBrief?: (taskId: string) => ReactNode
  renderCitation?: (source: ChatMessageSourceRef) => ReactNode
  renderMessageActions?: (message: ChatMessage) => ReactNode
  onOpenGuide: (request: OpenGuideRequest) => Promise<void>
  dismissedAnchorMessages: ReadonlySet<string>
  onDismissAnchorMessage: (messageId: string) => void
  citeStatus: Record<string, "pending" | "done" | "error">
  onCiteSource: (messageId: string, sourceKey: string, source: ChatMessageSourceRef) => void
  onApproveDraft: (draft: ChatActionDraftPayload) => Promise<ChatActionDraftPayload | void>
  onRejectDraft: (draft: ChatActionDraftPayload, reason?: string) => Promise<ChatActionDraftPayload | void>
  onUpdateDraft: (draft: ChatActionDraftPayload) => Promise<ChatActionDraftPayload | void>
  onRefreshDraft: (draft: ChatActionDraftPayload) => Promise<ChatActionDraftPayload>
  nativePresentation: Map<string, NativeActionPresentation>
  setNativePresentation: Dispatch<SetStateAction<Map<string, NativeActionPresentation>>>
  copiedId: string | null
  onCopy: (text: string, id: string) => void
  onUseAnswerInForm: (text: string) => void
}

export function ChatMessageItem({
  message,
  messages,
  open,
  readOnly,
  inFlightId,
  anchorMessageId,
  config,
  context,
  canOpenSkillSetup,
  enableChatAttachments,
  attachmentFilesCount,
  filesId,
  isLoading,
  sendPending,
  historyLoading,
  canRetry,
  onOpenFiles,
  onRetryQuestion,
  onOpenSavedImports,
  renderImportTask,
  renderImportReviewBrief,
  renderCitation,
  renderMessageActions,
  onOpenGuide,
  dismissedAnchorMessages,
  onDismissAnchorMessage,
  citeStatus,
  onCiteSource,
  onApproveDraft,
  onRejectDraft,
  onUpdateDraft,
  onRefreshDraft,
  nativePresentation,
  setNativePresentation,
  copiedId,
  onCopy,
  onUseAnswerInForm,
}: ChatMessageItemProps) {
  const { t } = useTranslation()
  const streaming = message.role === "assistant" && inFlightId !== null && message.id === `${inFlightId}:assistant`
  const provisional = streaming || message.stopped === true
  const withheld = message.role === "assistant" && isWithheldAnswerNotice(message.content)
  const output = config?.onOpenGuide ? chatOutputs(message, context, provisional) : undefined
  const turnId = message.metadata?.turnId
  const originalQuestion = message.contextRecovery && turnId
    ? messages.find(entry => entry.role === "user" && entry.metadata?.turnId === turnId && !entry.metadata.historyTruncated)?.content
    : undefined

  return (
    <div
      data-chat-message-id={message.id}
      tabIndex={message.id === anchorMessageId ? -1 : undefined}
      data-testid={`erp-ai-chat-message-${message.role}`}
      className={cn("flex w-full", message.role === "user" ? "justify-end" : "justify-start")}
    >
      <div className={cn(
        "flex min-w-0 flex-col gap-2",
        message.role === "user" ? "items-end max-w-[90%]" : "items-start w-full",
      )}>
        <div className={cn(
          "max-w-full min-w-0 break-words text-sm leading-6",
          message.role === "user"
            ? "rounded-2xl rounded-br-md border border-border bg-card px-4 py-2.5 text-foreground"
            : "w-full max-w-[72ch] text-foreground",
        )}>
          {message.content ? (
            message.role === "assistant" && !provisional
              ? <ChatAnswerMarkdown content={withheld ? t("aiChat.turn.withheld") : output?.body ?? message.content} />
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
              <Button type="button" size="sm" variant="outline" aria-controls={filesId} disabled={isLoading || sendPending} onClick={onOpenFiles}>
                {t("aiChat.recovery.attachSource", { defaultValue: "Attach source" })}
              </Button>
            )}
            {originalQuestion && turnId && canRetry && (
              <Button type="button" size="sm" variant="outline" disabled={isLoading || sendPending || historyLoading} onClick={() => onRetryQuestion({ turnId, question: originalQuestion })}>
                {attachmentFilesCount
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
          message.reviewBriefTaskId && renderImportReviewBrief
            ? renderImportReviewBrief(message.reviewBriefTaskId)
            : message.importTaskIds?.length && renderImportTask
              ? message.importTaskIds.map(taskId => <Fragment key={taskId}>{renderImportTask(taskId)}</Fragment>)
              : message.importTasks?.map(status => <ImportTaskStatusCard key={status.taskId} status={status} companyId={context?.companyId} />)
        ) : null}
        {output && <OutputCards messageId={message.id} outputs={output.outputs} missing={output.missing} onOpen={onOpenGuide} />}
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
                    onDismissAnchorMessage(message.id)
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
            <ul className="space-y-2 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
              {(message.sources as ChatMessageSourceRef[]).map((src, i) => {
                const scope = src.entity_type ?? src.source_kind ?? "ref"
                const idLabel =
                  src.entity_id != null && String(src.entity_id) !== ""
                    ? String(src.entity_id)
                    : src.passage_id != null
                      ? String(src.passage_id)
                      : null
                const citationLabel = src.label ?? (idLabel != null ? `${scope} #${idLabel}` : scope)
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
"mr-1 inline-flex rounded px-1 py-px text-xs font-medium",
                        isLive ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
                      )}
                      title={src.snapshot_at ? t("aiChat.sourceAsOf", { time: src.snapshot_at }) : undefined}
                    >
                      {badgeLabel}
                    </span>
                    {renderCitation?.(src) ?? (src.source_kind === "managed_document_selection" && config?.onOpenDocumentSource ? (
                      <button type="button" className="text-start text-primary underline-offset-2 hover:underline"
                        onClick={() => config.onOpenDocumentSource?.(src)}>
                        {citationLabel}
                      </button>
                    ) : src.href ? (
                      <a href={src.href} className="text-primary hover:underline underline-offset-2">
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
                        onClick={() => onCiteSource(message.id, sourceKey, src)}
                        className={cn(
                          "ml-1.5 inline-flex items-center gap-0.5 rounded px-1 py-px text-xs font-medium underline-offset-2",
                          status === "done"
                            ? "text-success"
                            : status === "error"
                              ? "text-destructive hover:underline"
                              : "text-primary hover:underline",
                        )}
                      >
                        {status === "pending" ? (
                          <Spinner aria-hidden="true" className="size-3.5" />
                        ) : status === "done" ? (
                          <Check className="size-3.5" />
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
                  onApprove={!readOnly && config?.onApproveActionDraft ? onApproveDraft : undefined}
                  onReject={!readOnly && config?.onRejectActionDraft ? onRejectDraft : undefined}
                  onUpdateDraft={!readOnly && config?.onUpdateActionDraft ? onUpdateDraft : undefined}
                  onRefresh={config?.onRefreshActionDraft ? onRefreshDraft : undefined}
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
        {!provisional ? (
          <div className="flex flex-wrap items-center gap-(--item-padding) pt-1">
            <span className="text-xs text-muted-foreground">
              {message.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
            {message.role === "assistant" && message.content && !withheld && (
              <button
                type="button"
                onClick={() => onCopy(message.content, message.id)}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring transition-colors pointer-coarse:size-11"
                aria-label="Copy answer"
                title="Copy answer"
              >
                {copiedId === message.id ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
              </button>
            )}
            {message.role === "assistant" && message.content && !readOnly && !withheld && !message.contextRecovery && !message.recoveryPath && !message.reviewBriefTaskId && (
              <button
                type="button"
                onClick={() => onUseAnswerInForm(message.content)}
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
              <span className="text-xs text-muted-foreground">{message.metadata.tokens}t</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
