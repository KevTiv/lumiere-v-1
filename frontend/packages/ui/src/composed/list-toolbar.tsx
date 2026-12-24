"use client"

import { PowerListToolbar, type PowerListTools } from "./power-list-toolbar"
import { useWorkspaceView } from "../lib/power-view"
import { Children, useCallback, useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, Settings2 } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

/** Presentation only: lists retain their own filtering, selection and persistence. */
export function ListToolbar({
  className, defaultOpen, open, onOpenChange,
  ...props
}: Omit<ComponentProps<typeof Collapsible>, "className"> & { className?: string }) {
  const [expanded, setExpanded] = useState(defaultOpen ?? false)
  useEffect(() => { setExpanded(defaultOpen ?? false) }, [defaultOpen])
  return (
    <Collapsible
      open={open ?? expanded}
      onOpenChange={(value, details) => {
        onOpenChange?.(value, details)
        if (!details.isCanceled) setExpanded(value)
      }}
      className={cn(
        "@container/list-toolbar ui-list-toolbar flex min-w-0 flex-col gap-2 rounded-(--panel-radius) border border-border/60 p-2.5 [overflow-wrap:anywhere]",
        className,
      )}
      {...props}
    />
  )
}

/**
 * Horizontally scrollable strip (used for leading status segments) that displays
 * edge gradient fades and left/right scroll chevrons only when content overflows.
 */
export function ListToolbarScrollStrip({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [overflow, setOverflow] = useState({ left: false, right: false })

  const updateOverflow = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const left = el.scrollLeft > 2
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateOverflow()
    el.addEventListener("scroll", updateOverflow, { passive: true })
    if (typeof ResizeObserver === "undefined") {
      return () => el.removeEventListener("scroll", updateOverflow)
    }
    const observer = new ResizeObserver(updateOverflow)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => {
      el.removeEventListener("scroll", updateOverflow)
      observer.disconnect()
    }
  }, [updateOverflow, children])

  const scrollByAmount = (delta: number) => {
    scrollRef.current?.scrollBy({ left: delta, behavior: "smooth" })
  }

  return (
    <div
      data-slot="list-toolbar-leading"
      data-overflow-left={overflow.left || undefined}
      data-overflow-right={overflow.right || undefined}
      className={cn("relative min-w-0 max-w-full shrink", className)}
    >
      <div ref={scrollRef} className="overflow-x-auto ui-no-scrollbar">
        {children}
      </div>
      {overflow.left ? (
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center bg-linear-to-r from-background via-background/85 to-transparent pr-3 [[data-slot=card]_&]:from-card [[data-slot=card]_&]:via-card/85">
          <button
            type="button"
            tabIndex={-1}
            data-slot="toolbar-scroll-chevron"
            data-testid="list-toolbar-scroll-left"
            aria-label={t("common.listToolbar.scrollLeft", { defaultValue: "Scroll filters left" })}
            onClick={() => scrollByAmount(-140)}
            className="pointer-events-auto inline-flex size-6 items-center justify-center rounded-sm border border-border bg-card/95 text-muted-foreground shadow-xs transition-colors hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {overflow.right ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center bg-linear-to-l from-background via-background/85 to-transparent pl-3 [[data-slot=card]_&]:from-card [[data-slot=card]_&]:via-card/85">
          <button
            type="button"
            tabIndex={-1}
            data-slot="toolbar-scroll-chevron"
            data-testid="list-toolbar-scroll-right"
            aria-label={t("common.listToolbar.scrollRight", { defaultValue: "Scroll filters right" })}
            onClick={() => scrollByAmount(140)}
            className="pointer-events-auto inline-flex size-6 items-center justify-center rounded-sm border border-border bg-card/95 text-muted-foreground shadow-xs transition-colors hover:text-foreground"
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function ListToolbarSearch({
  hasValue,
  children,
  className,
}: {
  hasValue?: boolean
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [inferredHasValue, setInferredHasValue] = useState(false)

  useEffect(() => {
    if (hasValue !== undefined) return
    const el = ref.current
    if (!el) return
    const sync = () => {
      const input = el.querySelector("input")
      setInferredHasValue(Boolean(input && input.value.length > 0))
    }
    sync()
    el.addEventListener("input", sync, true)
    el.addEventListener("change", sync, true)
    return () => {
      el.removeEventListener("input", sync, true)
      el.removeEventListener("change", sync, true)
    }
  }, [hasValue, children])

  const effectiveHasValue = hasValue ?? inferredHasValue

  return (
    <div
      ref={ref}
      data-slot="list-toolbar-search"
      data-has-value={effectiveHasValue ? "true" : "false"}
      className={cn(
        "min-w-[11rem] flex-1 basis-48 transition-[width,min-width,flex-basis] duration-150 @min-[40rem]/list-fields:min-w-[9rem] @min-[40rem]/list-fields:max-w-[14rem] @min-[54rem]/list-fields:max-w-xs",
        className,
      )}
    >
      {children}
    </div>
  )
}

export function ListToolbarFields({
  leading,
  search,
  searchHasValue,
  children,
  settings,
  actions,
  activeFilterCount = 0,
  pinFilters = false,
  powerTools,
}: {
  leading?: ReactNode
  search?: ReactNode
  searchHasValue?: boolean
  children?: ReactNode
  settings?: ReactNode
  actions?: ReactNode
  activeFilterCount?: number
  pinFilters?: boolean
  powerTools?: PowerListTools
}) {
  const { t } = useTranslation()
  const filters = useListDisclosure()
  const more = useListDisclosure()
  const actionsId = useId()
  const filterCount = Children.count(children)
  const { listScope } = useWorkspaceView()
  if (powerTools) {
    return (
      <PowerListToolbar
        key={listScope}
        tools={powerTools}
        leading={leading && <ListToolbarScrollStrip>{leading}</ListToolbarScrollStrip>}
        filters={filterCount ? children : undefined}
        activeFilterCount={activeFilterCount}
        search={search}
        actions={actions}
      />
    )
  }
  if (!leading && !search && !filterCount && !settings) return actions ?? null

  const inlineTracks = [
    search && "minmax(0,2fr)",
    filterCount > 0 && `repeat(${filterCount},minmax(0,1fr))`,
    settings && "auto",
  ]
    .filter(Boolean)
    .join(" ")
  const searchBesideSettings = search && settings && filterCount === 0
  const layout = searchBesideSettings
    ? "grid-cols-[minmax(0,1fr)_auto] [&>[data-slot=list-toolbar-search]]:col-span-1"
    : filterCount <= 2
      ? "@min-[32rem]/list-fields:grid-cols-(--list-field-tracks) @min-[32rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
      : filterCount <= 4
        ? "@min-[42rem]/list-fields:grid-cols-(--list-field-tracks) @min-[42rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
        : "@min-[42rem]/list-fields:grid-cols-4"

  return (
    <div className="@container/list-fields min-w-0">
      <div className="ui-list-strip flex min-w-0 flex-col gap-2">
        <div className="contents @min-[40rem]/list-fields:flex @min-[40rem]/list-fields:min-w-0 @min-[40rem]/list-fields:flex-1 @min-[40rem]/list-fields:items-end @min-[40rem]/list-fields:gap-2">
          {leading ? <ListToolbarScrollStrip>{leading}</ListToolbarScrollStrip> : null}
          <div
            data-slot="list-toolbar-fields"
            className={cn("grid min-w-0 flex-1 grid-cols-2 items-end gap-2 [&>:only-child]:col-span-full", layout)}
            style={filterCount <= 4 ? ({ "--list-field-tracks": inlineTracks } as CSSProperties) : undefined}
          >
            {search && (
              <ListToolbarSearch hasValue={searchHasValue} className="col-span-2 min-w-0">
                {search}
              </ListToolbarSearch>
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
        "max-w-full items-end justify-end gap-1.5 [&>button]:h-auto [&>button]:py-1.5 [&>button]:leading-4",
        className,
      )}
      {...props}
    />
  )
}

export function ListToolbarSettingsTrigger() {
  const { t } = useTranslation()
  const label = t("common.listToolbar.viewSettings", { defaultValue: "View settings" })
  return (
    <CollapsibleTrigger
      render={<Button variant="outline" size="icon-sm" aria-label={label} title={label} />}
    >
      <Settings2 aria-hidden />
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
