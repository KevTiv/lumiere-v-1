"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Check, ChevronLeft, ChevronRight } from "lucide-react"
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
 * Compact horizontally scrollable KPI strip: one quiet bordered surface split by hairline
 * dividers. Cells never truncate their figures — overflow scrolls sideways with edge fades
 * and ‹ › arrows only on the side that has more content.
 */
export function KpiStrip({ tiles, loading = false, className }: KpiStripProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [fadeLeft, setFadeLeft] = useState(false)
  const [fadeRight, setFadeRight] = useState(false)

  const syncFades = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    setFadeLeft(el.scrollLeft > 2)
    setFadeRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
  }, [])

  useEffect(() => {
    syncFades()
    const el = scrollerRef.current
    if (!el) return
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncFades)
    observer?.observe(el)
    window.addEventListener("resize", syncFades)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", syncFades)
    }
  }, [syncFades, tiles.length, loading])

  if (tiles.length === 0) return null

  const scrollByStep = (direction: -1 | 1) => {
    scrollerRef.current?.scrollBy({ left: direction * 240, behavior: "smooth" })
  }

  return (
    <div className={cn("relative min-w-0", className)}>
      {fadeLeft ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-px left-px z-10 w-9 rounded-l-[7px] bg-gradient-to-r from-card to-transparent"
          />
          <button
            type="button"
            onClick={() => scrollByStep(-1)}
            aria-label="Scroll metrics left"
            className="absolute top-1/2 -left-3 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full border border-ctl-border bg-card text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </button>
        </>
      ) : null}

      <div
        ref={scrollerRef}
        onScroll={syncFades}
        tabIndex={0}
        className="ui-surface ui-no-scrollbar flex overflow-x-auto snap-x snap-proximity scroll-smooth rounded-(--panel-radius) border border-border bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="kpi-strip"
        data-loading={loading ? "true" : undefined}
      >
        {tiles.map((tile) => {
          const helpConfig = typeof tile.help === "string" ? { definition: tile.help } : tile.help
          const body = (
            <>
              <div className="flex w-full min-w-0 items-center gap-1">
                <span title={tile.label} className="min-w-0 truncate text-xs font-medium text-muted-foreground">{tile.label}</span>
                {tile.active && tile.onSelect && <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />}
                {helpConfig ? (
                  <span
                    className="opacity-0 transition-opacity group-hover/kpi:opacity-100 focus-within:opacity-100"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <MetricInfoPopover label={tile.label} {...helpConfig} />
                  </span>
                ) : null}
              </div>
              {loading ? (
                <Skeleton className="mt-1 h-5 w-16" data-testid={`kpi-tile-${tile.key}-loading`} />
              ) : (
                <div className="mt-0.5 flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">
                  <span
                    className={cn(
                      workspaceStyles.metricValue,
                      "min-w-0 text-lg leading-6",
                      toneValueClass[tile.tone ?? "default"],
                    )}
                    data-testid={`kpi-tile-${tile.key}-value`}
                  >
                    {tile.value}
                  </span>
                  {tile.hint ? (
                    <span className="text-xs text-muted-foreground">{tile.hint}</span>
                  ) : null}
                </div>
              )}
            </>
          )
          const base =
            "group/kpi flex min-w-[180px] flex-1 shrink-0 snap-start flex-col items-start border-s border-divider px-(--panel-padding) py-2.5 text-left pointer-coarse:min-h-11 first:border-s-0"
          if (!tile.onSelect) {
            return (
              <div key={tile.key} className={base} data-testid={`kpi-tile-${tile.key}`}>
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
                "cursor-pointer transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                tile.active && "bg-accent/55",
              )}
            >
              {body}
            </button>
          )
        })}
      </div>

      {fadeRight ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-px right-px z-10 w-9 rounded-r-[7px] bg-gradient-to-l from-card to-transparent"
          />
          <button
            type="button"
            onClick={() => scrollByStep(1)}
            aria-label="Scroll metrics right"
            className="absolute top-1/2 -right-3 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full border border-ctl-border bg-card text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  )
}
