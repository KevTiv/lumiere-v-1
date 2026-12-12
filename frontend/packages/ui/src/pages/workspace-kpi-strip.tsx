"use client"

import * as React from "react"
import { cn } from "../lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"

export interface KpiStripItem {
  id: string
  label: string
  value: React.ReactNode
  hint?: string
  tone?: "default" | "warning" | "destructive" | "positive"
  active?: boolean
  onSelect?: () => void
}

const toneClasses: Record<NonNullable<KpiStripItem["tone"]>, string> = {
  default: "text-foreground",
  warning: "text-amber-700 dark:text-amber-400",
  destructive: "text-destructive",
  positive: "text-emerald-700 dark:text-emerald-400",
}

/**
 * Compact single-row KPI strip for worklist headers so data rows stay above the fold.
 */
export function WorkspaceKpiStrip({
  items,
  label = "Key metrics",
  className,
}: {
  items: readonly KpiStripItem[]
  label?: string
  className?: string
}) {
  if (items.length === 0) return null

  return (
    <section
      aria-label={label}
      data-slot="workspace-kpi-strip"
      className={cn(
        "grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] divide-y divide-border overflow-hidden rounded-(--control-radius) border border-border bg-card sm:divide-x sm:divide-y-0",
        className,
      )}
    >
      {items.map((item) => {
        const inner = (
          <>
            <span className="block text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">
              {item.label}
            </span>
            <span
              className={cn(
                workspaceStyles.metricValue,
                "mt-0.5 block text-lg leading-tight [overflow-wrap:anywhere]",
                toneClasses[item.tone ?? "default"],
              )}
            >
              {item.value}
            </span>
            {item.hint ? (
              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                {item.hint}
              </span>
            ) : null}
          </>
        )

        if (item.onSelect) {
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.active}
              onClick={item.onSelect}
              className={cn(
                "min-w-0 px-(--panel-padding) py-(--item-padding) text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
                item.active && "bg-muted/80",
              )}
            >
              {inner}
            </button>
          )
        }

        return (
          <div key={item.id} className="min-w-0 px-(--panel-padding) py-(--item-padding)">
            {inner}
          </div>
        )
      })}
    </section>
  )
}
