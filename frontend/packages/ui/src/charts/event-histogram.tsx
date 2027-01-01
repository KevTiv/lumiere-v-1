"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { TimeBucket } from "../lib/audit-log-model"
import { cn } from "../lib/utils"
import { markAnchor, MarkTooltip, type MarkAnchor } from "./mark-tooltip"

/** Smallest even 1/2/5 step ceiling, so the middle gridline is a whole number. */
function axisMax(peak: number): number {
  for (let unit = 1; ; unit *= 10) {
    for (const step of [2, 4, 10]) if (peak <= step * unit) return step * unit
  }
}

export interface EventHistogramProps {
  label: string
  buckets: readonly TimeBucket[]
  /** Label the axis with times inside one day, or with dates across several. */
  axis: "time" | "date"
  className?: string
}

/** Event volume over equal time buckets, with the exact range on hover. */
export function EventHistogram({ label, buckets, axis, className }: EventHistogramProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n?.resolvedLanguage ?? i18n?.language
  const [active, setActive] = useState<{ index: number; anchor: MarkAnchor } | null>(null)
  const max = axisMax(Math.max(0, ...buckets.map(({ count }) => count)))
  const total = buckets.reduce((sum, { count }) => sum + count, 0)
  const tick = new Intl.DateTimeFormat(locale, axis === "time" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" })
  const moment = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  const every = Math.max(1, Math.ceil(buckets.length / 7))
  const hovered = active ? buckets[active.index] : undefined

  return (
    <div className={cn("min-w-0", className)} data-testid="event-histogram">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs tabular-nums text-muted-foreground">
        <div aria-hidden="true" className="flex h-28 flex-col justify-between text-end leading-none">
          <span>{max}</span><span>{max / 2}</span><span>0</span>
        </div>
        <div
          role="img"
          aria-label={`${label}. ${t("settings.auditLog.events", { count: total })}`}
          className="relative flex h-28 min-w-0"
          onPointerLeave={() => setActive(null)}
        >
          <span className="absolute inset-x-0 top-0 border-t border-divider" />
          <span className="absolute inset-x-0 top-1/2 border-t border-divider" />
          <span className="absolute inset-x-0 bottom-0 border-t border-border" />
          {buckets.map((bucket, index) => (
            <div
              key={bucket.start.getTime()}
              data-count={bucket.count}
              className={cn("relative flex h-full min-w-0 flex-1 items-end justify-center px-px", active?.index === index && "bg-muted")}
              onPointerEnter={(event) => setActive({ index, anchor: markAnchor(event.currentTarget) })}
            >
              {bucket.count > 0 && (
                <span className="w-full max-w-6 rounded-t-sm bg-primary" style={{ height: `max(2px, ${(bucket.count / max) * 100}%)` }} />
              )}
            </div>
          ))}
        </div>
        <span />
        <div aria-hidden="true" className="mt-1.5 flex min-w-0">
          {buckets.map((bucket, index) => (
            <span key={bucket.start.getTime()} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
              {index % every === 0 ? tick.format(bucket.start) : ""}
            </span>
          ))}
        </div>
      </div>
      {active && hovered && (
        <MarkTooltip anchor={active.anchor}>
          <span className="block font-medium">{t("settings.auditLog.events", { count: hovered.count })}</span>
          <span className="block text-muted-foreground">{moment.formatRange(hovered.start, hovered.end)}</span>
        </MarkTooltip>
      )}
    </div>
  )
}
