"use client"

import * as React from "react"

import { cn } from "../lib/utils"
import {
  ProcessStatusBadge,
  type ProcessStatus,
  type ProcessTone,
} from "./process-tree"

const SEGMENT_BAR_CLASS: Record<ProcessTone, string> = {
  neutral: "bg-muted-foreground/55",
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  info: "bg-info",
  destructive: "bg-destructive",
  "category-1": "bg-category-1",
  "category-2": "bg-category-2",
  "category-3": "bg-category-3",
  "category-4": "bg-category-4",
  "category-5": "bg-category-5",
  "category-6": "bg-category-6",
  "category-7": "bg-category-7",
}

export interface ProcessTimelineSegment {
  id: string
  /** Offset from left edge in percentage [0, 100]. */
  startPercent: number
  /** Width in percentage [0, 100]. */
  widthPercent: number
  tone?: ProcessTone
  /** Accessible / hover label describing the activity phase (e.g. "Reads", "Approval"). */
  label?: string
}

export interface ProcessTimelineRow {
  id: string
  title: React.ReactNode
  detail?: React.ReactNode
  status?: ProcessStatus
  statusLabel?: string
  segments: ReadonlyArray<ProcessTimelineSegment>
  testId?: string
}

export interface ProcessTimelineLegendItem {
  label: string
  tone: ProcessTone
}

export interface ProcessTimelineProps {
  rows: ReadonlyArray<ProcessTimelineRow>
  /** Ruler labels across the horizontal axis (e.g. ["0m", "2m", "4m", "6m", "Now"]). */
  ticks?: ReadonlyArray<string>
  /** Optional color legend rendered below the timeline tracks. */
  legend?: ReadonlyArray<ProcessTimelineLegendItem>
  /** Optional total elapsed duration shown alongside the legend (e.g. "8m 42s"). */
  elapsedLabel?: React.ReactNode
  /** Optional column heading for the branch label column. */
  branchColumnLabel?: string
  ariaLabel?: string
  className?: string
  testId?: string
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

/**
 * Companion parallel-execution timeline for `ProcessBranch`, visualizing
 * concurrent workflow branches, tool activity, and human gates on a shared ruler.
 */
export function ProcessTimeline({
  rows,
  ticks = ["0m", "2m", "4m", "6m", "Now"],
  legend,
  elapsedLabel,
  branchColumnLabel = "Branch",
  ariaLabel = "Execution timeline",
  className,
  testId = "process-timeline",
}: ProcessTimelineProps) {
  if (rows.length === 0) return null

  return (
    <div
      data-slot="process-timeline"
      data-testid={testId}
      aria-label={ariaLabel}
      className={cn("min-w-0 space-y-3", className)}
    >
      <div className="overflow-x-auto">
        <div className="min-w-[28rem] space-y-2.5">
          {/* Ruler */}
          <div className="grid grid-cols-12 items-center gap-3 border-b border-divider pb-1.5 text-xs text-muted-foreground">
            <div className="col-span-4 font-medium">{branchColumnLabel}</div>
            <div className="col-span-8 flex items-center justify-between font-mono tabular-nums">
              {ticks.map((tick, index) => (
                <span key={`${tick}-${index}`}>{tick}</span>
              ))}
            </div>
          </div>

          {/* Parallel branch rows */}
          <ul role="list" className="space-y-2.5">
            {rows.map((row) => (
              <li
                key={row.id}
                data-slot="process-timeline-row"
                data-testid={row.testId}
                className="grid grid-cols-12 items-center gap-3"
              >
                <div className="col-span-4 min-w-0">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {row.title}
                    </span>
                    {row.status && (
                      <ProcessStatusBadge
                        status={row.status}
                        label={row.statusLabel}
                        className="scale-95 origin-right"
                      />
                    )}
                  </div>
                  {row.detail != null && row.detail !== "" && (
                    <p className="truncate text-xs text-muted-foreground">{row.detail}</p>
                  )}
                </div>

                <div
                  className="relative col-span-8 h-6 overflow-hidden rounded-md bg-muted/50"
                  role="group"
                  aria-label={
                    typeof row.title === "string"
                      ? `${row.title} activity`
                      : "Branch activity"
                  }
                >
                  {row.segments.map((segment) => {
                    const start = clampPercent(segment.startPercent)
                    const maxWidth = Math.max(0, 100 - start)
                    const width = Math.min(clampPercent(segment.widthPercent), maxWidth)
                    return (
                      <span
                        key={segment.id}
                        title={segment.label}
                        className={cn(
                          "absolute top-1 bottom-1 rounded-sm opacity-90 transition-[width,inset]",
                          SEGMENT_BAR_CLASS[segment.tone ?? "info"],
                        )}
                        style={{
                          insetInlineStart: `${start}%`,
                          width: `${Math.max(width, width > 0 ? 1.5 : 0)}%`,
                        }}
                      >
                        {segment.label && <span className="sr-only">{segment.label}</span>}
                      </span>
                    )
                  })}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {(legend?.length || elapsedLabel) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-2 text-xs text-muted-foreground">
          {legend?.length ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {legend.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={cn("size-2 shrink-0 rounded-full", SEGMENT_BAR_CLASS[item.tone])}
                  />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          ) : (
            <span />
          )}
          {elapsedLabel && (
            <span className="font-mono tabular-nums text-muted-foreground">
              {elapsedLabel}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export type ProcessViewMode = "tree" | "timeline"

export interface ProcessViewToggleProps {
  value: ProcessViewMode
  onValueChange: (value: ProcessViewMode) => void
  treeLabel?: string
  timelineLabel?: string
  ariaLabel?: string
  className?: string
  testId?: string
}

/**
 * Compact segmented control for switching a `ProcessBranch` between `Tree` and `Timeline`.
 */
export function ProcessViewToggle({
  value,
  onValueChange,
  treeLabel = "Tree",
  timelineLabel = "Timeline",
  ariaLabel = "Execution view",
  className,
  testId = "process-view-toggle",
}: ProcessViewToggleProps) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-slot="process-view-toggle"
      data-testid={testId}
      className={cn(
        "inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs",
        className,
      )}
    >
      <button
        type="button"
        aria-pressed={value === "tree"}
        onClick={() => onValueChange("tree")}
        className={cn(
          "min-h-6 rounded-sm px-2.5 py-0.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
          value === "tree"
            ? "bg-card text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {treeLabel}
      </button>
      <button
        type="button"
        aria-pressed={value === "timeline"}
        onClick={() => onValueChange("timeline")}
        className={cn(
          "min-h-6 rounded-sm px-2.5 py-0.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
          value === "timeline"
            ? "bg-card text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {timelineLabel}
      </button>
    </div>
  )
}
