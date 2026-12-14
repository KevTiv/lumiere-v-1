"use client"

import { Children, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react"
import { Settings2 } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

/** Presentation only: lists retain their own filtering, selection and persistence. */
export function ListToolbar({
  className,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "className"> & { className?: string }) {
  return (
    <Collapsible
      className={cn(
        "ui-list-toolbar flex min-w-0 flex-col gap-2 rounded-(--panel-radius) border border-border/60 p-2.5 [overflow-wrap:anywhere]",
        className,
      )}
      {...props}
    />
  )
}

export function ListToolbarFields({
  search,
  children,
  settings,
  actions,
  activeFilterCount = 0,
  pinFilters = false,
}: {
  search?: ReactNode
  children?: ReactNode
  settings?: ReactNode
  actions?: ReactNode
  activeFilterCount?: number
  pinFilters?: boolean
}) {
  const { t } = useTranslation()
  const filters = useListDisclosure()
  const more = useListDisclosure()
  const actionsId = useId()
  const filterCount = Children.count(children)
  if (!search && !filterCount && !settings) return actions ?? null

  const inlineTracks = [
    search && "minmax(0,2fr)",
    filterCount > 0 && `repeat(${filterCount},minmax(0,1fr))`,
    settings && "auto",
  ]
    .filter(Boolean)
    .join(" ")
  const layout =
    filterCount <= 2
      ? "@min-[32rem]/list-fields:grid-cols-(--list-field-tracks) @min-[32rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
      : filterCount <= 4
        ? "@min-[42rem]/list-fields:grid-cols-(--list-field-tracks) @min-[42rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
        : "@min-[42rem]/list-fields:grid-cols-4"

  return (
    <div className="@container/list-fields min-w-0">
      <div className="ui-list-strip flex min-w-0 flex-col gap-2">
        <div
          data-slot="list-toolbar-fields"
          className={cn("grid min-w-0 grid-cols-2 items-end gap-2 [&>:only-child]:col-span-full", layout)}
          style={filterCount <= 4 ? ({ "--list-field-tracks": inlineTracks } as CSSProperties) : undefined}
        >
          {search && (
            <div data-slot="list-toolbar-search" className="col-span-2 min-w-0">
              {search}
            </div>
          )}
          {filterCount > 0 && !pinFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ui-list-toggle"
              data-testid="list-filters-toggle"
              {...filters.trigger}
            >
              {t("common.listToolbar.filters", { defaultValue: "Filters" })}
              {activeFilterCount > 0 && <span className="font-semibold tabular-nums">{activeFilterCount}</span>}
            </Button>
          )}
          {(settings || actions) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ui-list-toggle"
              data-testid="list-actions-toggle"
              {...more.trigger}
              aria-controls={[settings && more.panel.id, actions && actionsId].filter(Boolean).join(" ")}
            >
              {t("common.listToolbar.more", { defaultValue: "More" })}
            </Button>
          )}
          {filterCount > 0 && (
            <div className="ui-list-filters contents" {...(pinFilters ? {} : filters.panel)}>
              {children}
            </div>
          )}
          {settings && (
            <div className="ui-list-settings min-w-0 max-w-full justify-self-end" {...more.panel}>
              {settings}
            </div>
          )}
        </div>
        {actions && (
          <div className="ui-list-actions contents" {...more.panel} id={actionsId}>
            {actions}
          </div>
        )}
      </div>
    </div>
  )
}

/** Keep the same fields mounted when a pane resizes, including unfinished edits. */
function useListDisclosure() {
  const id = useId()
  const ref = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  return {
    trigger: {
      ref,
      "aria-controls": id,
      "aria-expanded": expanded,
      onClick: () => setExpanded((open) => !open),
    },
    panel: {
      id,
      "data-expanded": expanded,
      onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Escape" || event.defaultPrevented || !expanded || !ref.current?.getClientRects().length)
          return
        if (!event.currentTarget.contains(event.target as Node)) return
        event.stopPropagation()
        setExpanded(false)
        ref.current.focus()
      },
    },
  }
}

export function ListToolbarField({
  label,
  children,
  className,
}: {
  label: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <label
      className={cn("flex min-w-0 flex-col gap-1 text-xs font-medium [&>button]:w-full [&>input]:w-full", className)}
    >
      <span className="ui-list-caption [overflow-wrap:anywhere]">{label}</span>
      {children}
    </label>
  )
}

export function ListToolbarActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        workspaceStyles.actions,
        "max-w-full items-end justify-end gap-1.5 [&>button]:h-auto [&>button]:py-1.5",
        className,
      )}
      {...props}
    />
  )
}

export function ListToolbarSettingsTrigger() {
  const { t } = useTranslation()
  return (
    <CollapsibleTrigger
      render={
        <Button
          variant="ghost"
          size="sm"
          className="h-auto max-w-full whitespace-normal py-1.5 text-muted-foreground"
        />
      }
    >
      <Settings2 aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {t("common.listToolbar.viewSettings", { defaultValue: "View settings" })}
      </span>
    </CollapsibleTrigger>
  )
}

export function ListToolbarSettings({
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & { className?: string }) {
  const { t } = useTranslation()
  return (
    <CollapsibleContent
      keepMounted
      role="region"
      aria-label={t("common.listToolbar.viewSettings", { defaultValue: "View settings" })}
      className={cn("flex min-w-0 flex-col gap-3 rounded-lg border bg-muted/20 p-3", className)}
      {...props}
    />
  )
}

export function ListSelectionActions({
  count,
  onClear,
  children,
}: {
  count: number
  onClear: () => void
  children: ReactNode[]
}) {
  const { t } = useTranslation()
  const more = useListDisclosure()
  const [primary, ...secondary] = children
  return (
    <div className="@container/list-fields min-w-0" data-testid="entity-selection-actions">
      <div className="ui-list-strip flex flex-wrap items-center gap-2 rounded-(--panel-radius) border border-primary/20 bg-primary/5 px-2 py-1.5">
        <span className="text-sm font-medium text-foreground">
          {t("common.listToolbar.selected", { count, defaultValue: `${count} selected` })}
        </span>
        {primary}
        {secondary.length > 0 && (
          <>
            <Button
              className="ui-list-toggle"
              size="sm"
              variant="outline"
              data-testid="selection-actions-toggle"
              {...more.trigger}
            >
              {t("common.listToolbar.more", { defaultValue: "More" })}
            </Button>
            <div className="ui-list-actions contents" {...more.panel}>
              {secondary}
            </div>
          </>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-auto max-w-full whitespace-normal"
          onClick={onClear}
          data-testid="entity-selection-clear"
        >
          {t("common.listToolbar.clearSelection", { defaultValue: "Clear selection" })}
        </Button>
      </div>
    </div>
  )
}
