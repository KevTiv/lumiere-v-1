"use client"

import { useRef, useState, type ComponentProps, type MutableRefObject } from "react"
import { Button } from "@lumiere/ui/components/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@lumiere/ui/components/dropdown-menu"
import { Ellipsis } from "lucide-react"
import { ChatHistoryPanel, type AIChatPanel } from "@lumiere/ui"
import { useUpdateAiChatSession } from "@lumiere/query-hooks/hooks/ai-memory"
import { toast } from "sonner"
import { i18n } from "@lumiere/i18n"
import { MAX_ASSISTANT_PINS, assistantSessionDate } from "@/lib/assistant-history"
import { assistantHistoryLink, type useAssistantChatHistory } from "@/lib/use-assistant-chat-history"
import { historyModuleLabel, storedRunnerReceipt, type InFlightTurn } from "./chat-helpers"

export interface UseErpAiChatHistoryPropsParams {
  readScope: Parameters<typeof useUpdateAiChatSession>[0]
  actorHistoryScope: string | null
  historyScope: string
  runnerReceiptKey: string
  sessionKey: string | null | undefined
  operatingCompanyId: number | null | undefined
  availableHistory: boolean
  history: ReturnType<typeof useAssistantChatHistory>
  allowedActionModules: readonly string[]
  inFlight: MutableRefObject<Map<string, InFlightTurn>>
  currentHistoryScope: MutableRefObject<string>
  onNewChat: () => void
  onDiscardContext: () => void
}

export function useErpAiChatHistoryProps({
  readScope,
  actorHistoryScope,
  historyScope,
  runnerReceiptKey,
  sessionKey,
  operatingCompanyId,
  availableHistory,
  history,
  allowedActionModules,
  inFlight,
  currentHistoryScope,
  onNewChat,
  onDiscardContext,
}: UseErpAiChatHistoryPropsParams): ComponentProps<typeof AIChatPanel>["history"] {
  const updateChatSession = useUpdateAiChatSession(readScope)
  const [undoArchiveScope, setUndoArchiveScope] = useState<string | null>(null)
  const [rename, setRename] = useState<{ scope: string; title: string } | null>(null)
  const [historyCommandError, setHistoryCommandError] = useState<{ scope: string; message: string } | null>(null)

  const conversation = availableHistory ? history.session.data : undefined
  const conversationTitle = conversation?.title?.trim() || i18n.t("aiChat.history.untitled", { defaultValue: "Untitled conversation" })
  const openRename = rename?.scope === historyScope ? rename : null
  const visibleHistoryError = historyCommandError?.scope === historyScope ? historyCommandError.message : null
  const setHistoryOpen = (open: boolean) => history.updateFilters({ open })
  const pendingConversation = useRef(false)
  const runUnsettled = () => inFlight.current.has(historyScope) || Boolean(storedRunnerReceipt(runnerReceiptKey))

  const commandDisabled = !conversation || updateChatSession.isPending || runUnsettled()
  const changeConversation = async (change: { archived: boolean } | { title: string }) => {
    if (!sessionKey || !conversation || runUnsettled() || pendingConversation.current
      || currentHistoryScope.current !== historyScope) return
    pendingConversation.current = true
    setHistoryCommandError(null)
    try {
      await updateChatSession.mutateAsync({ sessionKey, ...change })
      if (currentHistoryScope.current !== historyScope) return
      setRename(null)
      if ("archived" in change) {
        setUndoArchiveScope(change.archived ? historyScope : null)
        toast.success(change.archived ? i18n.t("aiChat.history.archivedToast") : i18n.t("aiChat.history.restoredToast"))
      }
    } catch (error) {
      if (currentHistoryScope.current === historyScope) setHistoryCommandError({
        scope: historyScope,
        message: error instanceof Error ? error.message : i18n.t("aiChat.history.updateFailed", { defaultValue: "The conversation could not be updated." }),
      })
    } finally {
      pendingConversation.current = false
    }
  }

  const historyActions = conversation ? (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {/* Full-screen chat is modal. Keep Undo within the active conversation's focus boundary. */}
      {!openRename && history.archived && undoArchiveScope === historyScope ? (
        <Button type="button" size="sm" variant="outline" disabled={commandDisabled}
          onClick={() => { void changeConversation({ archived: false }) }}>
          {i18n.t("aiChat.history.undoArchive")}
        </Button>
      ) : null}
      {openRename ? (
        <form className="flex min-w-0 flex-wrap items-center gap-1" onSubmit={event => {
          event.preventDefault()
          if (openRename.title.trim()) void changeConversation({ title: openRename.title.trim() })
        }}>
          <label className="sr-only" htmlFor="assistant-thread-title">{i18n.t("aiChat.history.threadTitle", { defaultValue: "Conversation title" })}</label>
          <input id="assistant-thread-title" value={openRename.title} maxLength={80} autoFocus
            className="h-8 min-w-0 max-w-full flex-1 rounded-md border bg-background px-2 text-sm"
            onChange={event => setRename({ scope: historyScope, title: event.target.value })}
          />
          <Button size="sm" type="submit" disabled={!openRename.title.trim() || updateChatSession.isPending}>{i18n.t("common.save")}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setRename(null)}>{i18n.t("common.cancel")}</Button>
        </form>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" aria-label={i18n.t("aiChat.history.conversationActions")}>
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={commandDisabled}
              onSelect={() => setRename({ scope: historyScope, title: conversationTitle })}>
              {i18n.t("aiChat.history.rename")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={commandDisabled}
              onSelect={() => { void changeConversation({ archived: !history.archived }) }}>
              {history.archived ? i18n.t("aiChat.history.restore") : i18n.t("aiChat.history.archive")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => {
              if (!operatingCompanyId || !sessionKey) return
              const href = assistantHistoryLink({ companyId: operatingCompanyId, sessionKey })
              void navigator.clipboard.writeText(new URL(href, window.location.origin).href).then(
                () => toast.success(i18n.t("aiChat.history.linkCopied")),
                () => toast.error(i18n.t("aiChat.history.linkFailed")),
              )
            }}>{i18n.t("aiChat.history.copyLink")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {visibleHistoryError ? <p role="alert" className="max-w-full basis-full break-words text-xs text-destructive">{visibleHistoryError}</p> : null}
    </div>
  ) : null

  const historyModules = [...allowedActionModules, "ai-assistant"]
    .map(value => ({ value, label: historyModuleLabel(value) }))

  const historyEntries = (history.listUnavailable ? [] : history.list.data?.pages ?? []).flatMap(page => page.data).flatMap(row => {
    const key = row.sessionKey ?? row.session_key
    if (!key) return []
    const date = assistantSessionDate(row, !history.filters.search.trim() && history.filters.sort === "created")
    return [{
      key,
      title: row.title?.trim() || i18n.t("aiChat.history.untitled", { defaultValue: "Untitled conversation" }),
      moduleLabel: row.module ? historyModuleLabel(row.module) : undefined,
      timestamp: date?.toLocaleDateString(i18n.language, { month: "short", day: "numeric" }),
      excerpt: row.searchSnippet ?? undefined,
      messageId: row.searchMessageId ?? undefined,
    }]
  })

  if (!actorHistoryScope) return undefined

  return {
    open: history.filters.open,
    onNewChat,
    onDiscardContext,
    onToggle: () => setHistoryOpen(!history.filters.open),
    title: conversation ? conversationTitle : undefined,
    actions: historyActions,
    archived: history.archived,
    unavailable: !availableHistory,
    loading: history.session.isFetching || (Boolean(conversation) && history.messages.isPending),
    error: history.session.isError || history.messages.isError || history.anchorMissing,
    onRetry: () => {
      void history.session.refetch()
      if (history.session.data) void history.messages.refetch()
    },
    onLoadOlder: history.messages.hasNextPage ? () => history.messages.fetchNextPage({ throwOnError: true }) : undefined,
    loadingOlder: history.messages.isFetchingNextPage,
    onLatest: history.messages.hasEvictedLatest ? history.messages.resetToLatest : undefined,
    anchorMessageId: history.anchorMessageId,
    content: (
      <ChatHistoryPanel
        entries={historyEntries}
        selectedKey={sessionKey}
        archived={history.filters.archived}
        onArchivedChange={archived => history.updateFilters({ archived })}
        search={history.filters.search}
        onSearchChange={search => history.updateFilters({ search, pinned: false })}
        sort={history.filters.sort}
        onSortChange={sort => history.updateFilters({ sort })}
        pins={{
          keys: history.filters.pins,
          only: history.filters.pinned,
          limit: MAX_ASSISTANT_PINS,
          onFilter: pinned => history.updateFilters({ pinned }),
          onToggle: history.togglePin,
        }}
        module={history.filters.module}
        modules={historyModules}
        onModuleChange={module => history.updateFilters({ module })}
        onSelect={entry => history.selectThread(entry.key, entry.messageId)}
        onBack={() => setHistoryOpen(false)}
        loading={history.list.isPending || history.list.isFetchingNextPage}
        error={history.list.isError}
        onRetry={() => { void history.list.refetch() }}
        onMore={history.list.hasNextPage ? () => { void history.list.fetchNextPage() } : undefined}
        actions={historyActions}
      />
    ),
  }
}
