"use client"

import { cn } from "../lib/utils"
import type { KpiTone } from "../lib/kpi-tiles"
import { Skeleton } from "./skeleton"
import { workspaceStyles } from "../lib/workspace-styles"
import { MetricInfoPopover, type MetricInfoPopoverProps } from "./contextual-help"

export type KpiTileHelp =
  | string
  | Pick<MetricInfoPopoverProps, "definition" | "formula" | "basis" | "scope" | "freshness">

export interface KpiStripTile {
  key: string
  label: string
  value: string | number
  hint?: string
  /** Optional contextual explanation popover describing how this KPI is computed. */
  help?: KpiTileHelp
  tone?: KpiTone
  active: boolean
  /** Absent for a figure that cannot filter; the tile is then plain text, not a button. */
  onSelect?: () => void
}

export interface KpiStripProps {
  tiles: readonly KpiStripTile[]
  loading?: boolean
  className?: string
}

const toneValueClass: Record<KpiTone, string> = {
  default: "text-foreground",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
}

/**
 * A row of actionable stat tiles above a list. A tile with `onSelect` is a toggle button
 * (`aria-pressed`) that narrows the list to the rows behind its figure; clicking it again clears.
 */
export function KpiStrip({ tiles, loading = false, className }: KpiStripProps) {
  if (tiles.length === 0) return null
  return (
    <div
      className={cn("grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2", className)}
      data-testid="kpi-strip"
      data-loading={loading ? "true" : undefined}
    >
      {tiles.map((tile) => {
        const helpConfig = typeof tile.help === "string" ? { definition: tile.help } : tile.help
        const body = (
          <>
            <div className="flex w-full min-w-0 items-center justify-between gap-1">
              <span title={tile.label} className="min-w-0 truncate text-xs font-medium text-muted-foreground">{tile.label}</span>
              {helpConfig ? (
                <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                  <MetricInfoPopover label={tile.label} {...helpConfig} />
                </span>
              ) : null}
            </div>
            {loading ? (
              <Skeleton className="mt-1 h-6 w-16 max-w-full" data-testid={`kpi-tile-${tile.key}-loading`} />
            ) : (
              <span
                className={cn(
                  workspaceStyles.metricValue,
                  "mt-1 max-w-full text-lg leading-tight [overflow-wrap:anywhere]",
                  toneValueClass[tile.tone ?? "default"],
                )}
                title={String(tile.value)}
                data-testid={`kpi-tile-${tile.key}-value`}
              >
                {tile.value}
              </span>
            )}
            {tile.hint ? <span title={tile.hint} className="mt-0.5 max-w-full truncate text-xs text-muted-foreground">{tile.hint}</span> : null}
          </>
        )
        const base =
          "flex min-w-0 flex-col items-start rounded-(--control-radius) border bg-card px-(--item-padding) py-2 text-left pointer-coarse:min-h-11"
        if (!tile.onSelect) {
          return (
            <div key={tile.key} className={cn(base, "border-border")} data-testid={`kpi-tile-${tile.key}`}>
              {body}
            </div>
          )
        }
        return (
          <button
            key={tile.key}
            type="button"
            aria-pressed={tile.active}
            onClick={tile.onSelect}
            data-testid={`kpi-tile-${tile.key}`}
            data-active={tile.active ? "true" : undefined}
            className={cn(
              base,
              "cursor-pointer transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tile.active ? "border-primary bg-primary/5" : "border-border",
            )}
          >
            {body}
          </button>
        )
      })}
    </div>
  )
}
