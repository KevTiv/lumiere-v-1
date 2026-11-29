"use client"

import { Children, type ComponentProps, type CSSProperties, type ReactNode } from "react"
import { Settings2 } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

/** Presentation only: lists retain their own filtering, selection and persistence. */
export function ListToolbar({ className, ...props }: Omit<ComponentProps<typeof Collapsible>, "className"> & { className?: string }) {
  return <Collapsible className={cn("flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 p-2.5 [overflow-wrap:anywhere] [&_button]:min-h-9 [&_input]:min-h-9 pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_input]:min-h-11", className)} {...props} />
}

export function ListToolbarFields({
  search,
  children,
  settings,
}: {
  search?: ReactNode
  children?: ReactNode
  settings?: ReactNode
}) {
  const filterCount = Children.count(children)
  if (!search && !filterCount && !settings) return null

  const inlineTracks = [
    search && "minmax(0,2fr)",
    filterCount > 0 && `repeat(${filterCount},minmax(0,1fr))`,
    settings && "auto",
  ].filter(Boolean).join(" ")
  const layout = filterCount <= 2
    ? "@min-[32rem]/list-fields:grid-cols-(--list-field-tracks) @min-[32rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
    : filterCount <= 4
      ? "@min-[42rem]/list-fields:grid-cols-(--list-field-tracks) @min-[42rem]/list-fields:[&>[data-slot=list-toolbar-search]]:col-span-1"
      : "@min-[42rem]/list-fields:grid-cols-4"

  return (
    <div className="@container/list-fields min-w-0">
      <div
        data-slot="list-toolbar-fields"
        className={cn("grid min-w-0 grid-cols-2 items-end gap-2 [&>:only-child]:col-span-full", layout)}
        style={filterCount <= 4 ? { "--list-field-tracks": inlineTracks } as CSSProperties : undefined}
      >
        {search && <div data-slot="list-toolbar-search" className="col-span-2 min-w-0">{search}</div>}
        {children}
        {settings && <div className="min-w-0 max-w-full justify-self-end">{settings}</div>}
      </div>
    </div>
  )
}

export function ListToolbarField({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return <label className={cn("flex min-w-0 flex-col gap-1 text-xs font-medium [&>button]:w-full [&>input]:w-full", className)}>
    <span className="[overflow-wrap:anywhere]">{label}</span>
    {children}
  </label>
}

export function ListToolbarActions({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn(workspaceStyles.actions, "max-w-full items-end justify-end gap-1.5 [&>button]:h-auto [&>button]:py-1.5", className)} {...props} />
}

export function ListToolbarSettingsTrigger() {
  const { t } = useTranslation()
  return <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="h-auto max-w-full whitespace-normal py-1.5 text-muted-foreground" />}>
    <Settings2 aria-hidden />
    <span className="min-w-0 [overflow-wrap:anywhere]">{t("common.listToolbar.viewSettings", { defaultValue: "View settings" })}</span>
  </CollapsibleTrigger>
}

export function ListToolbarSettings({ className, ...props }: Omit<ComponentProps<typeof CollapsibleContent>, "className"> & { className?: string }) {
  const { t } = useTranslation()
  return <CollapsibleContent
    keepMounted
    role="region"
    aria-label={t("common.listToolbar.viewSettings", { defaultValue: "View settings" })}
    className={cn("flex min-w-0 flex-col gap-3 rounded-lg border bg-muted/20 p-3", className)}
    {...props}
  />
}
