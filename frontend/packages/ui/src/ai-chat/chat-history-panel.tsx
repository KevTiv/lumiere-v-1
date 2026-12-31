"use client"

import { useId, type ReactNode } from "react"
import { ArrowLeft, Pin, Plus, Search } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import type { AiChatSessionOrder } from "@lumiere/query-hooks/hooks/ai-memory"

export type ChatHistoryEntry = {
  key: string
  title: string
  moduleLabel?: string
  timestamp?: string
  excerpt?: string
  messageId?: string
}

// Server order spans the entire history. Grouping must not reorder loaded pages.
function historySections(entries: readonly ChatHistoryEntry[], group: boolean, fallback: string) {
  if (!group) return [{ label: "", rows: entries }]
  const groups = new Map<string, ChatHistoryEntry[]>()
  for (const entry of entries) {
    const label = entry.moduleLabel || fallback
    const rows = groups.get(label)
    if (rows) rows.push(entry)
    else groups.set(label, [entry])
  }
  return Array.from(groups, ([label, rows]) => ({ label, rows }))
}

type ChatPins = {
  keys: readonly string[]
  limit: number
  only: boolean
  onToggle: (key: string) => void
  onFilter: (pinned: boolean) => void
}

function PinButton({ entry, pins }: { entry: ChatHistoryEntry; pins: ChatPins }) {
  const { t } = useTranslation()
  const pinned = pins.keys.includes(entry.key)
  const full = !pinned && pins.keys.length >= pins.limit
  const label = pinned
    ? t("aiChat.history.unpin", { title: entry.title })
    : t("aiChat.history.pin", { title: entry.title })
  return (
    <Button
      size="icon"
      variant="ghost"
      className="mt-1 size-8 shrink-0"
      aria-label={label}
      aria-pressed={pinned}
      disabled={full}
      title={full ? t("aiChat.history.pinLimit", { limit: pins.limit }) : label}
      onClick={() => pins.onToggle(entry.key)}
    >
      <Pin aria-hidden="true" className={pinned ? "fill-current" : "text-muted-foreground"} />
    </Button>
  )
}

export type ChatHistoryPanelProps = {
  entries: readonly ChatHistoryEntry[]
  sort?: AiChatSessionOrder
  onSortChange?: (order: AiChatSessionOrder) => void
  pins?: ChatPins
  selectedKey?: string | null
  archived: boolean
  onArchivedChange: (archived: boolean) => void
  search: string
  onSearchChange: (search: string) => void
  module: string
  modules: readonly { value: string; label: string }[]
  onModuleChange: (module: string) => void
  onSelect: (entry: ChatHistoryEntry) => void
  onNewChat?: () => void
  onBack: () => void
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  onMore?: () => void
  actions?: ReactNode
}

export function ChatHistoryPanel({
  entries,
  selectedKey,
  archived,
  onArchivedChange,
  search,
  onSearchChange,
  module,
  modules,
  onModuleChange,
  onSelect,
  onNewChat,
  onBack,
  loading,
  error,
  onRetry,
  onMore,
  actions,
  sort = "recent",
  onSortChange,
  pins,
}: ChatHistoryPanelProps) {
  const { t } = useTranslation()
  const searching = Boolean(search.trim())
  const sections = historySections(entries, sort === "module" && !searching, t("aiChat.history.general"))
  const searchId = useId()
  const filterId = useId()
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="space-y-3 border-b p-(--panel-padding)">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            {t("aiChat.history.back", { defaultValue: "Back to chat" })}
          </Button>
          {onNewChat ? <Button size="sm" onClick={onNewChat}>
            <Plus aria-hidden="true" />
            {t("aiChat.history.newChat", { defaultValue: "New chat" })}
          </Button> : null}
        </div>
        <div className="relative">
          <label htmlFor={searchId} className="sr-only">
            {t("aiChat.history.search", { defaultValue: "Search conversations" })}
          </label>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={searchId}
            data-assistant-history-search
            type="search"
            value={search}
            maxLength={80}
            placeholder={t("aiChat.history.search", { defaultValue: "Search conversations" })}
            onChange={(event) => onSearchChange(event.target.value)}
            className="pl-8"
          />
        </div>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("aiChat.history.status", { defaultValue: "Conversation status" })}
        >
          <Button
            variant={archived ? "ghost" : "secondary"}
            size="sm"
            aria-pressed={!archived}
            onClick={() => onArchivedChange(false)}
          >
            {t("aiChat.history.recent", { defaultValue: "Recent" })}
          </Button>
          <Button
            variant={archived ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={archived}
            onClick={() => onArchivedChange(true)}
          >
            {t("aiChat.history.archived", { defaultValue: "Archived" })}
          </Button>
          {pins && pins.keys.length > 0 && !searching ? (
            <Button
              className="ml-auto"
              variant={pins.only ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={pins.only}
              onClick={() => pins.onFilter(!pins.only)}
            >
              <Pin aria-hidden="true" />
              {t("aiChat.history.pinned")}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <span id={filterId} className="sr-only">
            {t("aiChat.history.module")}
          </span>
          <Select
            value={module || "all"}
            onValueChange={(value) => onModuleChange(value && value !== "all" ? value : "")}
          >
            <SelectTrigger aria-labelledby={filterId} className="px-2 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("aiChat.history.allModules")}</SelectItem>
              {modules.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {onSortChange && !searching ? (
            <Select
              value={sort}
              onValueChange={(value) => {
                if (value === "recent" || value === "module" || value === "title" || value === "created")
                  onSortChange(value)
              }}
            >
              <SelectTrigger className="px-2 text-xs" aria-label={t("aiChat.history.sort")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="recent">{t("aiChat.history.newest")}</SelectItem>
                <SelectItem value="created">{t("aiChat.history.created")}</SelectItem>
                <SelectItem value="module">{t("aiChat.history.byModule")}</SelectItem>
                <SelectItem value="title">{t("aiChat.history.byTitle")}</SelectItem>
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2" aria-busy={loading}>
        {sections.map(({ label, rows }) => (
          <section key={label} className="min-w-0">
            {label ? (
              <h4 className="flex items-center justify-between gap-2 px-2.5 pt-3 pb-1 text-xs font-semibold text-muted-foreground">
                <span className="truncate">{label}</span>
                <span className="tabular-nums">{rows.length}</span>
              </h4>
            ) : null}
            <ul className="space-y-0.5">
              {rows.map((entry) => (
                <li key={entry.key} className="flex items-start gap-0.5">
                  <Button
                    variant={selectedKey === entry.key ? "secondary" : "ghost"}
                    size="sm"
                    className="h-auto min-h-11 min-w-0 flex-1 flex-col items-start gap-0.5 whitespace-normal px-2.5 py-2 text-left"
                    aria-current={selectedKey === entry.key ? "true" : undefined}
                    aria-label={entry.title}
                    onClick={() => onSelect(entry)}
                  >
                    <span className="flex w-full min-w-0 items-baseline gap-2">
                      <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{entry.title}</span>
                      {entry.timestamp ? (
                        <span className="shrink-0 text-xs font-normal text-muted-foreground">{entry.timestamp}</span>
                      ) : null}
                    </span>
                    {!label && entry.moduleLabel ? (
                      <span className="max-w-full truncate text-xs font-normal text-muted-foreground">
                        {entry.moduleLabel}
                      </span>
                    ) : null}
                    {entry.excerpt ? (
                      <span className="line-clamp-2 text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
                        {entry.excerpt}
                      </span>
                    ) : null}
                  </Button>
                  {pins ? <PinButton pins={pins} entry={entry} /> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {error ? (
          <div className="space-y-2 p-2" role="alert">
            <p className="text-sm text-destructive">
              {t("aiChat.history.loadFailed", { defaultValue: "Conversation history could not be loaded." })}
            </p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("common.retry", { defaultValue: "Retry" })}
            </Button>
          </div>
        ) : null}
        {loading ? (
          <p role="status" className="p-2 text-sm text-muted-foreground">
            {t("aiChat.history.loading", { defaultValue: "Loading conversations…" })}
          </p>
        ) : null}
        {!loading && !error && !entries.length && !onMore ? (
          <p className="p-2 text-sm text-muted-foreground">
            {t("aiChat.history.empty", { defaultValue: "No matching conversations." })}
          </p>
        ) : null}
        {onMore && !error ? (
          <Button variant="ghost" size="sm" className="mt-2 w-full" disabled={loading} onClick={onMore}>
            {t("aiChat.history.loadMore", { defaultValue: "Load more conversations" })}
          </Button>
        ) : null}
      </div>
      {actions ? <div className="shrink-0 border-t p-2">{actions}</div> : null}
    </div>
  )
}
