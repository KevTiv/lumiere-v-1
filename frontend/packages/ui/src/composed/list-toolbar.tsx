"use client"

import { Children, useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

/**
 * Presentation only: lists retain their own filtering, selection and persistence.
 * Enforces one consistent 32px desktop control height across search, filters, and actions,
 * while preserving 44px touch targets on coarse pointers.
 */
export function ListToolbar({ className, ...props }: Omit<ComponentProps<typeof Collapsible>, "className"> & { className?: string }) {
  return (
    <Collapsible
      data-slot="list-toolbar"
      className={cn(
        "@container/list-toolbar flex min-w-0 flex-col gap-2 [&_button:not([data-slot=status-segment]):not([data-slot=filter-chip]):not([data-slot=toolbar-scroll-chevron])]:h-8 [&_input]:h-8 [&_[data-slot=select-trigger]]:h-8 pointer-coarse:[&_button:not([data-slot=filter-chip]):not([data-slot=toolbar-scroll-chevron])]:min-h-11 pointer-coarse:[&_input]:min-h-11 pointer-coarse:[&_[data-slot=select-trigger]]:min-h-11",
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
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center bg-gradient-to-r from-background via-background/85 to-transparent pr-3">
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
        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center bg-gradient-to-l from-background via-background/85 to-transparent pl-3">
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
}: {
  leading?: ReactNode
  search?: ReactNode
  searchHasValue?: boolean
  children?: ReactNode
  settings?: ReactNode
}) {
  const filterCount = Children.toArray(children).length
  if (!leading && !search && !filterCount && !settings) return null

  return (
    <div className="@container/list-fields min-w-0">
      <div
        data-slot="list-toolbar-fields"
        className="flex min-w-0 flex-wrap items-center gap-2 @min-[40rem]/list-fields:flex-nowrap"
      >
        {leading ? <ListToolbarScrollStrip>{leading}</ListToolbarScrollStrip> : null}
        {search ? (
          <ListToolbarSearch hasValue={searchHasValue}>
            {search}
          </ListToolbarSearch>
        ) : null}
        {filterCount > 0 ? (
          <div
            data-slot="list-toolbar-filters"
            className="flex min-w-0 flex-1 flex-wrap items-center gap-2 @min-[40rem]/list-fields:flex-nowrap @min-[40rem]/list-fields:overflow-x-auto ui-no-scrollbar"
          >
            {children}
          </div>
        ) : null}
        {settings ? <div className="ml-auto shrink-0">{settings}</div> : null}
      </div>
    </div>
  )
}

export function ListToolbarField({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label
      className={cn(
        "flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground [&>button]:w-full [&>input]:w-full [[data-slot=list-toolbar-fields]_&]:flex-row [[data-slot=list-toolbar-fields]_&]:items-center [[data-slot=list-toolbar-fields]_&]:gap-0 [[data-slot=list-toolbar-fields]_&>span]:sr-only",
        className,
      )}
    >
      <span className="[overflow-wrap:anywhere]">{label}</span>
      {children}
    </label>
  )
}

export function ListToolbarActions({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn(workspaceStyles.actions, "max-w-full items-center justify-end gap-2", className)} {...props} />
}

export function ListToolbarSettingsTrigger() {
  const { t } = useTranslation()
  const label = t("common.listToolbar.viewSettings", { defaultValue: "View settings" })
  return (
    <CollapsibleTrigger
      render={
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={label}
          title={label}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        />
      }
    >
      <SlidersHorizontal className="size-3.5" aria-hidden />
    </CollapsibleTrigger>
  )
}

export function ListToolbarSettings({ className, ...props }: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & { className?: string }) {
  const { t } = useTranslation()
  return (
    <CollapsibleContent
      keepMounted
      role="region"
      aria-label={t("common.listToolbar.viewSettings", { defaultValue: "View settings" })}
      className={cn("ui-surface flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3", className)}
      {...props}
    />
  )
}
