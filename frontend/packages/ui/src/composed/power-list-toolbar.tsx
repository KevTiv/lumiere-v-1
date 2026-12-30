"use client"

import { useId, useRef, useState, type ReactNode } from "react"
import { Bookmark, Check, ChevronDown, Columns3, ListFilter, LockKeyhole, Trash2, X } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Checkbox } from "../components/checkbox"
import { Input } from "../components/input"
import { useListViews } from "../lib/list-view-sync"
import { ListDefaults, SyncNotice, type ListDraft } from "./list-defaults"
import {
  activeFilterEntries,
  MAX_SAVED_FILTERS,
  removeSavedFilter,
  upsertSavedFilter,
  toggleHiddenColumn,
} from "../lib/entity-table-view"
import type { ColumnPreset } from "../lib/workspace-access"
import { cn } from "../lib/utils"

interface SavedViews {
  draft?: ListDraft
  label: string
  entries: readonly { name: string; summary: string; matches: boolean }[]
  description: ReactNode
  onSave: (name: string) => void
  onApply: (name: string) => void
  onRemove: (name: string) => void
}

interface ColumnSettings {
  items: readonly { key: string; label: string }[]
  hidden: readonly string[]
  required?: readonly string[]
  presets?: readonly ColumnPreset[]
  onChange: (hidden: string[]) => void
  density?: ReactNode
  grouping?: ReactNode
}

/** The list owns query state, persistence, permission checks and the meaning of a saved view. */
export interface PowerListTools {
  saved?: SavedViews
  columns?: ColumnSettings
  filterHint?: ReactNode
  activeFilters?: ReactNode
  onClearFilters?: () => void
}

type Panel = "filters" | "saved" | "columns"

export function PowerListToolbar({
  tools: { saved, columns, filterHint, activeFilters, onClearFilters },
  filters,
  activeFilterCount = 0,
  search,
  leading,
  actions,
}: {
  tools: PowerListTools
  filters?: ReactNode
  activeFilterCount?: number
  search?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
}) {
  const { t } = useTranslation()
  const id = useId()
  const [panel, setPanel] = useState<Panel | null>(null)
  const [name, setName] = useState("")
  const [lastApplied, setLastApplied] = useState<string>()
  const trigger = useRef<HTMLButtonElement | null>(null)
  const close = () => {
    setPanel(null)
    trigger.current?.focus()
  }
  const visible = columns?.items.filter(({ key }) => !columns.hidden.includes(key)).length ?? 0
  const matching =
    saved?.entries.find((entry) => entry.matches && entry.name === lastApplied) ??
    saved?.entries.find((entry) => entry.matches)
  const effective = useListViews()?.snapshot?.effective
  const draft = saved?.draft?.current
  const defaultView = effective?.view
  const activeDefault =
    defaultView &&
    draft &&
    defaultView.search === draft.search &&
    Object.keys(activeFilterEntries(defaultView.filters)).length === Object.keys(draft.filters).length &&
    Object.entries(draft.filters).every(([key, value]) => defaultView.filters[key] === value) &&
    columns?.items.every(
      ({ key }) => !!defaultView.hiddenColumns?.includes(key) === !!draft.hiddenColumns?.includes(key),
    )
  const defaultLabel =
    effective?.audience === "company"
      ? t("common.listToolbar.companyDefault", { defaultValue: "Company default" })
      : t("common.listToolbar.roleDefault", { defaultValue: "Role default" })
  const activeName = matching?.name ?? (activeDefault ? defaultLabel + " · " + defaultView.name : undefined)
  const buttons = [
    filters && {
      key: "filters" as const,
      label: t("common.listToolbar.filters", { defaultValue: "Filters" }),
      icon: ListFilter,
      detail: activeFilterCount || null,
    },
    saved && {
      key: "saved" as const,
      label: saved.label,
      icon: Bookmark,
      detail: saved.entries.length || null,
    },
    columns && {
      key: "columns" as const,
      label: t("common.listToolbar.columns", { defaultValue: "Columns" }),
      icon: Columns3,
      detail: columns.items.length > 1 ? `${visible}/${columns.items.length}` : null,
    },
  ]
  const current = buttons.find((item) => item && item.key === panel)
  return (
    <div
      className="@container/tools min-w-0 space-y-2"
      data-testid="power-list-toolbar"
      onKeyDown={(event) => {
        if (
          !panel ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node)
        )
          return
        event.stopPropagation()
        close()
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {leading}
        {search && (
          <div className="min-w-0 basis-full @min-[40rem]/tools:min-w-44 @min-[40rem]/tools:max-w-sm @min-[40rem]/tools:flex-1 [&_.ui-list-caption]:sr-only">
            {search}
          </div>
        )}
        <div className="flex min-w-0 max-w-full basis-full flex-wrap items-center gap-1.5 @min-[40rem]/tools:basis-auto">
          {buttons.map((item) => {
            if (!item) return null
            const { key, label, icon: Icon, detail } = item
            const open = panel === key
            return (
              <Button
                key={key}
                id={id + key}
                type="button"
                variant="outline"
                size="sm"
                className={cn(
                  "h-auto min-h-8 max-w-full flex-1 gap-1.5 px-2 py-1.5 text-xs pointer-coarse:min-h-11 @min-[40rem]/tools:flex-initial @min-[40rem]/tools:px-3",
                  open && "border-primary/40 aria-expanded:bg-primary/10 aria-expanded:text-primary",
                )}
                aria-label={label}
                aria-expanded={open}
                aria-controls={open ? id + "-panel" : undefined}
                onClick={(event) => {
                  trigger.current = event.currentTarget
                  setPanel(open ? null : key)
                }}
              >
                <Icon className="hidden size-3.5 @min-[19rem]/tools:block" aria-hidden />
                <span className="truncate">{label}</span>
                {detail && (
                  <span
                    className={cn(
                      "rounded px-1 text-[11px] tabular-nums",
                      key === "filters"
                        ? "bg-primary text-primary-foreground"
                        : "hidden bg-muted text-muted-foreground @min-[30rem]/tools:inline",
                    )}
                  >
                    {detail}
                  </span>
                )}
                <ChevronDown
                  aria-hidden
                  className={cn("hidden size-3.5 @min-[46rem]/tools:block", open && "rotate-180")}
                />
              </Button>
            )
          })}
        </div>
        {actions && <div className="ml-auto min-w-0 max-w-full">{actions}</div>}
      </div>
      {(activeName || activeFilters || onClearFilters) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {activeName && (
            <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
              <Bookmark aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">{activeName}</span>
            </span>
          )}
          {activeFilters}
          {onClearFilters && (
            <Button
              type="button"
              className="text-xs text-muted-foreground"
              size="sm"
              variant="ghost"
              data-testid="power-clear-filters"
              onClick={onClearFilters}
            >
              {t("common.entityView.noResults.clear", { defaultValue: "Clear filters" })}
            </Button>
          )}
        </div>
      )}
      {current && (
        <section
          id={id + "-panel"}
          aria-labelledby={id + current.key}
          className="relative min-w-0 rounded-(--panel-radius) border bg-muted/25 p-(--panel-padding)"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute right-2 top-2 text-muted-foreground"
            aria-label={t("common.close", { defaultValue: "Close" })}
            onClick={close}
          >
            <X aria-hidden />
          </Button>
          {panel === "filters" && (
            <>
              <div className="mr-9 grid min-w-0 gap-3 @min-[34rem]/tools:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] [&_[data-slot=select-trigger]]:w-full">
                {filters}
              </div>
              {filterHint && <p className="mt-2 text-xs text-muted-foreground">{filterHint}</p>}
            </>
          )}
          {panel === "saved" && saved && (
            <SavedViewsPanel
              saved={saved}
              name={name}
              setName={setName}
              matching={matching?.name}
              onDone={(applied) => {
                setLastApplied(applied)
                close()
              }}
            />
          )}
          {panel === "columns" && columns && <ColumnsPanel {...columns} visible={visible} />}
        </section>
      )}
    </div>
  )
}

function SavedViewsPanel({
  saved,
  name,
  setName,
  matching,
  onDone,
}: {
  saved: SavedViews
  name: string
  setName: (name: string) => void
  matching?: string
  onDone: (name: string) => void
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const sync = useListViews()
  const remote = sync?.snapshot
  const writable = !sync || !!remote?.canSave
  const disabled = !!sync?.busy || !!sync?.error
  const [removing, setRemoving] = useState<string>()
  const trimmed = name.trim()
  const duplicate = saved.entries.some((entry) => entry.name.toLowerCase() === trimmed.toLowerCase())
  const full = !!remote && !duplicate && remote.views.length >= MAX_SAVED_FILTERS
  const submit = async () => {
    if (!trimmed || disabled || full || !writable) return
    if (sync) {
      if (!remote || !saved.draft) return
      const views = upsertSavedFilter(remote.views, { name: trimmed, ...saved.draft.current })
      if (!(await sync.save("personal", views))) return
    } else saved.onSave(trimmed)
    setName("")
    onDone(trimmed)
  }
  return (
    <div className="grid min-w-0 gap-3 @min-[40rem]/tools:grid-cols-2 @min-[40rem]/tools:gap-6">
      <div className="min-w-0">
        <h3 className="mb-1 text-sm font-medium">{saved.label}</h3>
        {saved.entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("common.listToolbar.noSaved", { defaultValue: "Your saved views will appear here." })}
          </p>
        ) : (
          <ul className="max-h-52 space-y-1 overflow-y-auto p-1">
            {saved.entries.map((entry, index) => (
              <li key={entry.name} className="flex min-w-0 items-center gap-1">
                {removing === entry.name ? (
                  <>
                    <span className="flex-1 truncate text-sm">{entry.name}</span>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setRemoving(undefined)}>
                      {t("common.cancel", { defaultValue: "Cancel" })}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={disabled || !writable}
                      onClick={async () => {
                        if (sync) {
                          if (
                            !remote ||
                            !(await sync.save("personal", removeSavedFilter(remote.views, entry.name)))
                          )
                            return
                        } else saved.onRemove(entry.name)
                        setRemoving(undefined)
                      }}
                    >
                      {t("common.delete", { defaultValue: "Delete" })}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-11 min-w-0 flex-1 justify-start px-2 py-1.5 text-left aria-pressed:bg-primary/10"
                      aria-pressed={matching === entry.name}
                      aria-label={entry.name}
                      aria-describedby={inputId + "-summary-" + index}
                      onClick={() => {
                        saved.onApply(entry.name)
                        onDone(entry.name)
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{entry.name}</span>
                        <span
                          id={inputId + "-summary-" + index}
                          className="line-clamp-2 whitespace-normal text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]"
                          title={entry.summary}
                        >
                          {entry.summary}
                        </span>
                      </span>
                      {entry.name === matching && <Check className="text-primary" aria-hidden />}
                    </Button>
                    {writable && (
                      <Button
                        type="button"
                        disabled={disabled}
                        size="icon-sm"
                        variant="ghost"
                        className="text-muted-foreground"
                        aria-label={t("common.listToolbar.deleteSaved", {
                          defaultValue: "Delete {{name}}",
                          name: entry.name,
                        })}
                        onClick={() => setRemoving(entry.name)}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        className="min-w-0 space-y-2 @min-[40rem]/tools:pr-9"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {writable && (
          <>
            <label className="block text-sm font-medium" htmlFor={inputId}>
              {t("common.listToolbar.saveCurrent", { defaultValue: "Save current view" })}
            </label>
            <div className="flex items-center gap-2">
              <Input
                id={inputId}
                className="min-w-0 flex-1 bg-background"
                value={name}
                disabled={!!sync?.busy}
                maxLength={60}
                placeholder={t("common.listToolbar.viewName", { defaultValue: "View name" })}
                onChange={(event) => setName(event.target.value)}
              />
              <Button size="sm" type="submit" disabled={!trimmed || disabled || full}>
                {duplicate
                  ? t("common.listToolbar.replace", { defaultValue: "Replace" })
                  : t("common.save", { defaultValue: "Save" })}
              </Button>
            </div>
            {full && (
              <p className="text-xs text-muted-foreground">
                {t("common.listToolbar.limit", {
                  defaultValue: "You have 20 views. Replace or delete a view to save another.",
                })}
              </p>
            )}
            <div className="text-xs leading-relaxed text-muted-foreground">{saved.description}</div>
          </>
        )}
        <SyncNotice />
      </form>
      {sync && saved.draft && <ListDefaults draft={saved.draft} close={() => onDone("")} />}
    </div>
  )
}

function ColumnsPanel({
  items,
  hidden,
  required = [],
  presets = [],
  onChange,
  density,
  grouping,
  visible,
}: ColumnSettings & { visible: number }) {
  const { t } = useTranslation()
  const keys = items.map(({ key }) => key)
  return (
    <div className="min-w-0 space-y-3">
      {items.length > 1 && (
        <>
          <div
            role="group"
            aria-label={t("common.listToolbar.presets", { defaultValue: "Column presets" })}
            className="mr-9 flex flex-wrap items-center gap-1.5"
          >
            {[
              { label: t("common.listToolbar.allColumns", { defaultValue: "All columns" }), columns: keys },
              ...presets,
            ].map((preset) => {
              if (!keys.some((key) => preset.columns.includes(key))) return null
              const next = keys.filter((key) => !required.includes(key) && !preset.columns.includes(key))
              const selected = keys.every((key) => next.includes(key) === hidden.includes(key))
              return (
                <Button
                  key={preset.label}
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-pressed={selected}
                  className="h-auto max-w-full whitespace-normal py-1.5 text-xs aria-pressed:border-primary/30 aria-pressed:bg-primary/10 aria-pressed:text-primary"
                  onClick={() => onChange(next)}
                >
                  {preset.label}
                </Button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 @min-[38rem]/tools:grid-cols-3 @min-[52rem]/tools:grid-cols-4">
            {items.map(({ key, label }) => {
              const checked = !hidden.includes(key)
              const locked = required.includes(key) || (checked && visible <= 1)
              return (
                <label
                  key={key}
                  className={cn(
                    "flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 text-[0.8125rem] pointer-coarse:min-h-11",
                    locked ? "text-muted-foreground" : "cursor-pointer hover:bg-muted",
                  )}
                >
                  <Checkbox
                    aria-label={label}
                    checked={checked}
                    disabled={locked}
                    onCheckedChange={() => onChange(toggleHiddenColumn(hidden, key, keys))}
                  />
                  <span className="min-w-0">{label}</span>
                  {locked && <LockKeyhole className="size-3 shrink-0" aria-hidden />}
                </label>
              )
            })}
          </div>
        </>
      )}
      {(density || grouping) && (
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-end gap-x-6 gap-y-2",
            items.length > 1 ? "border-t pt-3" : "pr-9",
          )}
        >
          {density && (
            <div className="min-w-0 space-y-1 text-xs font-medium">
              <p>{t("financeReview.density", { defaultValue: "Row density" })}</p>
              {density}
            </div>
          )}
          {grouping}
        </div>
      )}
    </div>
  )
}
