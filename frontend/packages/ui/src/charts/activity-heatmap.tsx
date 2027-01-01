"use client"

import { useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useTranslation } from "@lumiere/i18n"
import { addDays, dayKey } from "../lib/audit-log-model"
import { cn } from "../lib/utils"
import { markAnchor, MarkTooltip, type MarkAnchor } from "./mark-tooltip"

export interface ActivityHeatmapProps {
  label: string
  /** Events per local calendar day, keyed by `dayKey`. */
  counts: ReadonlyMap<string, number>
  from: Date
  to: Date
  /** The oldest loaded day. Earlier days are marked as not loaded instead of as zero. */
  loadedFrom?: string
  selectedDay?: string | null
  onSelectDay?: (day: string | null) => void
  className?: string
}

/** One hue, light to dark; opacity over the surface reverses the ramp in dark themes. */
const LEVELS = ["bg-muted", "bg-primary/25", "bg-primary/50", "bg-primary/75", "bg-primary"] as const
const NOT_LOADED = "border border-dashed border-border bg-transparent"

function level(count: number, max: number): number {
  return count === 0 ? 0 : Math.max(1, Math.ceil((count / max) * 4))
}

/** Calendar heatmap: a column per week and a row per weekday, Sunday first. */
export function ActivityHeatmap({ label, counts, from, to, loadedFrom, selectedDay, onSelectDay, className }: ActivityHeatmapProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n?.resolvedLanguage ?? i18n?.language
  const gridRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<{ key: string; anchor: MarkAnchor } | null>(null)
  const fromKey = dayKey(from)
  const toKey = dayKey(to)

  const days = useMemo(() => {
    const [year = 0, month = 1, day = 1] = fromKey.split("-").map(Number)
    const start = new Date(year, month - 1, day)
    const list: { key: string; date: Date }[] = []
    for (let date = start; dayKey(date) <= toKey; date = addDays(date, 1)) list.push({ key: dayKey(date), date })
    return list
  }, [fromKey, toKey])

  const lead = days[0]?.date.getDay() ?? 0
  const weeks = Math.ceil((lead + days.length) / 7)
  const max = Math.max(1, ...days.map(({ key }) => counts.get(key) ?? 0))
  const columns = { gridTemplateColumns: `repeat(${weeks}, minmax(0.75rem, 1fr))` }
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" })
  const monthName = new Intl.DateTimeFormat(locale, { month: "short" })
  const fullDay = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" })
  const isLoaded = (key: string) => !loadedFrom || key >= loadedFrom
  const tabStop = days.some(({ key }) => key === selectedDay) ? selectedDay : days.at(-1)?.key

  // Label the week holding the 1st of each month, and the first week unless the next label would collide.
  const months = days.flatMap(({ date }, index) => date.getDate() === 1 || index === 0
    ? [{ column: Math.floor((lead + index) / 7) + 1, name: monthName.format(date) }] : [])
  const monthLabels = months.filter((month, index) => index > 0 || !months[1] || months[1].column - month.column > 2)

  function describe(key: string): string {
    if (!isLoaded(key)) return t("settings.auditLog.notLoaded")
    const count = counts.get(key) ?? 0
    return t(key === loadedFrom ? "settings.auditLog.atLeastEvents" : "settings.auditLog.events", { count })
  }

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key]
    const target = event.key === "Home" ? 0 : event.key === "End" ? days.length - 1 : offset === undefined ? -1 : index + offset
    if (offset === undefined && event.key !== "Home" && event.key !== "End") return
    event.preventDefault()
    const day = days[target]
    if (day) gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${day.key}"]`)?.focus()
  }

  const activeDay = active && days.find(({ key }) => key === active.key)
  return (
    <div className={cn("min-w-0 space-y-3", className)} data-testid="activity-heatmap">
      <div className="overflow-x-auto p-1">
        <div className="grid w-full min-w-fit grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span />
          <div aria-hidden="true" className="grid h-4 gap-1" style={columns}>
            {monthLabels.map(({ column, name }) => (
              <span key={column} className="whitespace-nowrap" style={{ gridColumnStart: column, gridRowStart: 1 }}>{name}</span>
            ))}
          </div>
          <div aria-hidden="true" className="grid grid-rows-7 gap-1">
            {Array.from({ length: 7 }, (_, day) => (
              // 4 January 1970 was a Sunday.
              <span key={day} className="flex h-5 items-center">{day % 2 === 1 ? weekday.format(new Date(1970, 0, 4 + day)) : ""}</span>
            ))}
          </div>
          <div
            ref={gridRef}
            role="group"
            aria-label={label}
            className="grid grid-flow-col grid-rows-7 gap-1"
            style={columns}
            onPointerLeave={() => setActive(null)}
          >
            {days.map(({ key, date }, index) => {
              const show = (element: Element) => setActive({ key, anchor: markAnchor(element) })
              return (
                <button
                  key={key}
                  type="button"
                  data-day={key}
                  data-level={isLoaded(key) ? level(counts.get(key) ?? 0, max) : "not-loaded"}
                  tabIndex={key === tabStop ? 0 : -1}
                  aria-label={`${fullDay.format(date)}: ${describe(key)}`}
                  aria-pressed={key === selectedDay}
                  aria-disabled={!isLoaded(key) || !onSelectDay || undefined}
                  style={index === 0 ? { gridRowStart: lead + 1 } : undefined}
                  className={cn(
                    "h-5 min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card",
                    isLoaded(key) ? LEVELS[level(counts.get(key) ?? 0, max)] : NOT_LOADED,
                    isLoaded(key) && onSelectDay ? "cursor-pointer hover:ring-1 hover:ring-foreground/50" : "cursor-default",
                    key === selectedDay && "ring-2 ring-foreground ring-offset-1 ring-offset-card",
                  )}
                  onPointerEnter={(event) => show(event.currentTarget)}
                  onFocus={(event) => show(event.currentTarget)}
                  onBlur={() => setActive(null)}
                  onKeyDown={(event) => moveFocus(event, index)}
                  onClick={() => { if (isLoaded(key)) onSelectDay?.(key === selectedDay ? null : key) }}
                />
              )
            })}
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {loadedFrom && loadedFrom > fromKey && (
          <span className="flex items-center gap-1.5"><span className={cn("size-3 rounded-sm", NOT_LOADED)} />{t("settings.auditLog.notLoaded")}</span>
        )}
        <span className="flex items-center gap-1">
          <span className="me-0.5">{t("settings.auditLog.less")}</span>
          {LEVELS.map((color) => <span key={color} className={cn("size-3 rounded-sm", color)} />)}
          <span className="ms-0.5">{t("settings.auditLog.more")}</span>
        </span>
      </div>
      {active && activeDay && (
        <MarkTooltip anchor={active.anchor}>
          <span className="block font-medium">{describe(active.key)}</span>
          <span className="block text-muted-foreground">{fullDay.format(activeDay.date)}</span>
        </MarkTooltip>
      )}
    </div>
  )
}
