"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import type { ComponentType, ReactNode } from "react"
import { TrendingDown, TrendingUp } from "lucide-react"
import { cn } from "../lib/utils"
import { MetricInfoPopover, type MetricInfoPopoverProps } from "./contextual-help"

export type StatCardTone = "default" | "success" | "warning" | "destructive" | "info"

const toneIconClass: Record<StatCardTone, string> = {
  default: "bg-muted text-muted-foreground",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  destructive: "bg-destructive/10 text-destructive",
  info: "bg-info/10 text-info",
}

export type StatCardHelp =
  | string
  | Pick<MetricInfoPopoverProps, "definition" | "formula" | "basis" | "scope" | "freshness">

export interface StatCardProps {
  label: ReactNode
  value: ReactNode
  icon?: ComponentType<{ className?: string }>
  /** Colours the icon only; the value stays neutral so numbers read calmly. */
  tone?: StatCardTone
  /** Percent change vs the previous period, shown as a ± delta pill under the value. */
  change?: number
  /** Comparison the delta refers to. Defaults to "vs last period". */
  changeLabel?: string
  /** Set when a rise is bad (costs, overdue): the delta's colours flip. */
  invertChange?: boolean
  /** Small line under the value (unit, context). Shown after the delta. */
  footer?: ReactNode
  /** Contextual explanation popover describing the metric formula, basis, and scope. */
  help?: StatCardHelp
  onClick?: () => void
  className?: string
  testId?: string
}

/** The one summary-figure tile used across dashboards and list headers. */
export function StatCard({
  label,
  value,
  icon: Icon,
  tone = "default",
  change,
  changeLabel = i18n.t("ui.components.statCard.vsLastPeriod"),
  invertChange = false,
  footer,
  help,
  onClick,
  className,
  testId,
}: StatCardProps) {
  useTranslation()
  const clickable = typeof onClick === "function"
  const helpConfig = typeof help === "string" ? { definition: help } : help
  const helpLabel = typeof label === "string" ? label : "Metric"
  return (
    <div
      data-testid={testId}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        clickable
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                onClick?.()
              }
            }
          : undefined
      }
      className={cn(
        "ui-surface group/stat min-w-0 max-w-full rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) [overflow-wrap:anywhere] group-data-[slot=stat-strip]/strip:min-w-[180px] group-data-[slot=stat-strip]/strip:flex-1 group-data-[slot=stat-strip]/strip:shrink-0 group-data-[slot=stat-strip]/strip:snap-start text-left group-data-[slot=stat-strip]/strip:rounded-none group-data-[slot=stat-strip]/strip:border-0 group-data-[slot=stat-strip]/strip:shadow-none",
        clickable && "cursor-pointer transition-colors hover:bg-muted/40",
        className,
      )}
    >
      <div className="mb-1 flex min-h-5 items-center gap-1.5">
        {Icon ? (
          <Icon className={cn("size-3.5 shrink-0", tone === "default" ? "text-muted-foreground" : toneIconClass[tone].split(" ").find((c) => c.startsWith("text-")))} aria-hidden="true" />
        ) : null}
        <span title={typeof label === "string" ? label : undefined} className="min-w-0 truncate text-xs font-medium text-muted-foreground">{label}</span>
        {helpConfig ? (
          <span
            className="opacity-0 transition-opacity group-hover/stat:opacity-100 focus-within:opacity-100"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <MetricInfoPopover label={helpLabel} {...helpConfig} />
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="min-w-0 text-(length:--metric-size) font-semibold leading-snug tabular-nums tracking-[-0.01em] text-foreground">{value}</p>
        {change !== undefined && Number.isFinite(change) ? (
          <StatDelta change={change} label={changeLabel} invert={invertChange} />
        ) : null}
      </div>
      {footer ? <div className="mt-0.5 text-xs text-muted-foreground">{footer}</div> : null}
    </div>
  )
}

/** "+12.4% vs last month" inline delta; green when the move is good, red when bad. */
export function StatDelta({ change, label, invert = false }: { change: number; label?: string; invert?: boolean }) {
  const good = invert ? change < 0 : change > 0
  const bad = invert ? change > 0 : change < 0
  const Icon = change < 0 ? TrendingDown : TrendingUp
  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 text-xs [overflow-wrap:anywhere]">
      <span
        className={cn(
          "inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 font-medium tabular-nums",
          good && "bg-success/10 text-success",
          bad && "bg-destructive/10 text-destructive",
          !good && !bad && "bg-muted text-muted-foreground",
        )}
      >
        {change !== 0 ? <Icon className="h-3 w-3 shrink-0" /> : null}
        {change > 0 ? "+" : ""}
        {change.toFixed(1)}%
      </span>
      {label ? <span className="min-w-0 text-muted-foreground">{label}</span> : null}
    </span>
  )
}

/** Compact horizontally scrollable strip so overflow metrics remain readable instead of truncating. */
export function StatCardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-slot="stat-strip"
      className={cn(
        "group/strip ui-surface ui-no-scrollbar flex min-w-0 overflow-x-auto snap-x snap-proximity divide-x divide-divider rounded-lg border border-border bg-card",
        className,
      )}
    >
      {children}
    </div>
  )
}
