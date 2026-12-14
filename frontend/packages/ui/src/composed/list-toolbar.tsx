"use client"

import { Children, type ComponentProps, type ReactNode } from "react"
import { SlidersHorizontal } from "lucide-react"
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
      className={cn(
        "@container/list-toolbar flex min-w-0 flex-col gap-2 [&_button:not([data-slot=status-segment]):not([data-slot=filter-chip])]:h-8 [&_input]:h-8 [&_[data-slot=select-trigger]]:h-8 pointer-coarse:[&_button:not([data-slot=filter-chip])]:min-h-11 pointer-coarse:[&_input]:min-h-11 pointer-coarse:[&_[data-slot=select-trigger]]:min-h-11",
        className,
      )}
      {...props}
    />
  )
}

export function ListToolbarFields({
  leading,
  search,
  children,
  settings,
}: {
  leading?: ReactNode
  search?: ReactNode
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
        {leading ? (
          <div data-slot="list-toolbar-leading" className="min-w-0 max-w-full shrink overflow-x-auto ui-no-scrollbar">
            {leading}
          </div>
        ) : null}
        {search ? (
          <div data-slot="list-toolbar-search" className="min-w-[11rem] flex-1 basis-48 @min-[40rem]/list-fields:max-w-xs">
            {search}
          </div>
        ) : null}
        {filterCount > 0 ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 @min-[40rem]/list-fields:flex-nowrap @min-[40rem]/list-fields:overflow-x-auto ui-no-scrollbar">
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
