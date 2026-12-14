"use client"

import { useCallback, useEffect, useId, useMemo, useState } from "react"
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import {
  HISTORY_PRESETS,
  historyPeriodDates,
  parseHistoryPeriod,
  serializeHistoryPeriod,
  validateHistoryPeriod,
  type HistoryBounds,
  type HistoryDates,
  type HistoryPeriod,
  type HistoryPreset,
} from "@lumiere/erp-shared/history-period"
import { Button } from "./button"
import { ButtonGroup } from "./button-group"
import { Input } from "./input"
import { Label } from "./label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"
import { cn } from "../lib/utils"

function isoToUtcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number]
  const dt = new Date(0)
  dt.setUTCFullYear(y, m - 1, d)
  dt.setUTCHours(0, 0, 0, 0)
  return dt
}

function utcDateToIso(dt: Date): string {
  const y = String(dt.getUTCFullYear()).padStart(4, "0")
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0")
  const d = String(dt.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function addUtcDays(iso: string, days: number): string {
  const dt = isoToUtcDate(iso)
  dt.setUTCDate(dt.getUTCDate() + days)
  return utcDateToIso(dt)
}

function isFullCalendarMonth(from: string, through: string): boolean {
  const start = isoToUtcDate(from)
  const end = isoToUtcDate(through)
  if (start.getUTCDate() !== 1) return false
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0))
  return start.getUTCFullYear() === end.getUTCFullYear()
    && start.getUTCMonth() === end.getUTCMonth()
    && end.getUTCDate() === lastDay.getUTCDate()
}

function stepHistoryWindow(
  value: HistoryPeriod,
  direction: -1 | 1,
  timeZone: string,
  coverage?: HistoryBounds,
): HistoryPeriod | null {
  if (value === "all") return null
  const todayDates = historyPeriodDates("today", { timeZone })
  const todayIso = todayDates.through ?? utcDateToIso(new Date())
  const current = historyPeriodDates(value, { timeZone, coverage })
  if (!current.from || !current.through) return null

  let nextFrom: string
  let nextThrough: string
  if (value === "ytd") {
    const year = isoToUtcDate(current.from).getUTCFullYear() + direction
    nextFrom = `${String(year).padStart(4, "0")}-01-01`
    nextThrough = `${String(year).padStart(4, "0")}-12-31`
  } else if (isFullCalendarMonth(current.from, current.through)) {
    const start = isoToUtcDate(current.from)
    const shiftedStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + direction, 1))
    const shiftedEnd = new Date(Date.UTC(shiftedStart.getUTCFullYear(), shiftedStart.getUTCMonth() + 1, 0))
    nextFrom = utcDateToIso(shiftedStart)
    nextThrough = utcDateToIso(shiftedEnd)
  } else {
    const spanDays = Math.max(
      1,
      Math.round((isoToUtcDate(current.through).getTime() - isoToUtcDate(current.from).getTime()) / 86_400_000) + 1,
    )
    nextFrom = addUtcDays(current.from, direction * spanDays)
    nextThrough = addUtcDays(current.through, direction * spanDays)
  }

  if (direction > 0 && nextFrom > todayIso) return null
  if (direction > 0 && nextThrough > todayIso) nextThrough = todayIso
  return { kind: "custom", from: nextFrom, through: nextThrough }
}

const presetLabels: Record<HistoryPreset, { key: string; defaultValue: string }> = {
  today: { key: "today", defaultValue: "Today" },
  "7d": { key: "last7Days", defaultValue: "Last 7 days" },
  "30d": { key: "last30Days", defaultValue: "Last 30 days" },
  "90d": { key: "last90Days", defaultValue: "Last 90 days" },
  "180d": { key: "last180Days", defaultValue: "Last 180 days" },
  ytd: { key: "yearToDate", defaultValue: "Year to date" },
  all: { key: "all", defaultValue: "All history" },
}

export interface HistoryPeriodSelectProps {
  value: HistoryPeriod
  onChange: (period: HistoryPeriod) => void
  timeZone?: string
  coverage?: HistoryBounds
  /** Source-calendar coverage can be supplied directly without converting timestamps. */
  coverageDates?: HistoryDates
  label?: string
  disabled?: boolean
  /** Enable `[` and `]` keyboard shortcuts to step backward/forward between windows. */
  enableShortcuts?: boolean
  className?: string
}

/** Custom dates are a draft until valid and applied; changing inputs never runs a partial query. */
export function HistoryPeriodSelect({
  value,
  onChange,
  timeZone = "UTC",
  coverage,
  coverageDates,
  label,
  disabled = false,
  enableShortcuts = false,
  className,
}: HistoryPeriodSelectProps) {
  const { t } = useTranslation()
  const id = useId()
  const valueKey = serializeHistoryPeriod(value)
  const [customEditing, setCustomEditing] = useState(typeof value === "object")
  const [from, setFrom] = useState(typeof value === "object" ? value.from : "")
  const [through, setThrough] = useState(typeof value === "object" ? value.through : "")
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    const selected = parseHistoryPeriod(valueKey)
    if (!selected) return
    setCustomEditing(typeof selected === "object")
    setFrom(typeof selected === "object" ? selected.from : "")
    setThrough(typeof selected === "object" ? selected.through : "")
    setSubmitted(false)
  }, [valueKey])

  const prevWindow = useMemo(
    () => stepHistoryWindow(value, -1, timeZone, coverage),
    [value, timeZone, coverage],
  )
  const nextWindow = useMemo(
    () => stepHistoryWindow(value, 1, timeZone, coverage),
    [value, timeZone, coverage],
  )
  const isHistorical = useMemo(() => {
    if (typeof value !== "object") return false
    const todayIso = historyPeriodDates("today", { timeZone }).through
    return todayIso != null && value.through < todayIso
  }, [value, timeZone])

  const step = useCallback((direction: -1 | 1) => {
    if (disabled) return
    const target = direction < 0 ? prevWindow : nextWindow
    if (target) onChange(target)
  }, [disabled, nextWindow, onChange, prevWindow])

  useEffect(() => {
    if (!enableShortcuts || disabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = (document.activeElement as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (document.activeElement as HTMLElement | null)?.isContentEditable) return
      if (event.key === "[") {
        if (prevWindow) { event.preventDefault(); onChange(prevWindow) }
      } else if (event.key === "]") {
        if (nextWindow) { event.preventDefault(); onChange(nextWindow) }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [disabled, enableShortcuts, nextWindow, onChange, prevWindow])

  const draft = { kind: "custom" as const, from, through }
  const validation = validateHistoryPeriod(draft)
  const errorCode = submitted && !validation.valid ? validation.error : null
  const error = errorCode === "invalid-from"
    ? t("common.historyPeriod.invalidFrom", { defaultValue: "Enter a valid start date." })
    : errorCode === "invalid-through"
      ? t("common.historyPeriod.invalidThrough", { defaultValue: "Enter a valid end date." })
      : errorCode === "reversed"
        ? t("common.historyPeriod.reversed", { defaultValue: "The end date must be on or after the start date." })
        : null
  const apply = () => {
    setSubmitted(true)
    if (validation.valid) onChange(validation.period)
  }

  return (
    <div className={cn("flex max-w-full flex-wrap items-end gap-2", className)}>
      <ButtonGroup>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          disabled={disabled || !prevWindow}
          onClick={() => step(-1)}
          title={t("common.historyPeriod.previousWindow", { defaultValue: "Previous period ([)" })}
          aria-label={t("common.historyPeriod.previousWindow", { defaultValue: "Previous period" })}
          data-testid="history-period-prev"
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </Button>
        <Select
          value={customEditing ? "custom" : typeof value === "string" ? value : "custom"}
          disabled={disabled}
          onValueChange={(next) => {
            setSubmitted(false)
            if (next === "custom") {
              const emptyCoverage = value === "all" && coverage?.startMs != null && coverage.startMs === coverage.endMs
              const dates = value === "all" && coverageDates ? coverageDates
                : emptyCoverage ? { from: null, through: null }
                  : historyPeriodDates(value, { timeZone, coverage })
              setFrom(dates.from ?? "")
              setThrough(dates.through ?? "")
              setCustomEditing(true)
            } else {
              const preset = HISTORY_PRESETS.find((candidate) => candidate === next)
              if (preset) {
                setCustomEditing(false)
                onChange(preset)
              }
            }
          }}
        >
          <SelectTrigger
            className="h-8 w-auto min-w-[min(9.5rem,100%)] max-w-full gap-1.5 rounded-none border-ctl-border bg-card px-2.5 text-[13px] font-medium"
            aria-label={label ?? t("common.historyPeriod.label", { defaultValue: "Date range" })}
          >
            <Calendar className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <SelectValue />
            {isHistorical ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-warning"
                title={t("common.historyPeriod.historicalIndicator", { defaultValue: "Viewing a previous period" })}
                aria-hidden="true"
              />
            ) : null}
          </SelectTrigger>
          <SelectContent align="end">
            {HISTORY_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>
                {t(`common.historyPeriod.${presetLabels[preset].key}`, { defaultValue: presetLabels[preset].defaultValue })}
              </SelectItem>
            ))}
            <SelectItem value="custom">
              {t("common.historyPeriod.custom", { defaultValue: "Custom dates" })}
            </SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          disabled={disabled || !nextWindow}
          onClick={() => step(1)}
          title={t("common.historyPeriod.nextWindow", { defaultValue: "Next period (])" })}
          aria-label={t("common.historyPeriod.nextWindow", { defaultValue: "Next period" })}
          data-testid="history-period-next"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </Button>
      </ButtonGroup>
      {customEditing && (
        <fieldset disabled={disabled} className="flex min-w-0 max-w-full flex-wrap items-end gap-2">
          <legend className="sr-only">
            {t("common.historyPeriod.customDates", { defaultValue: "Custom date range" })}
          </legend>
          <div className="min-w-0 space-y-1">
            <Label htmlFor={id + "-from"}>{t("common.historyPeriod.from", { defaultValue: "From" })}</Label>
            <Input
              id={id + "-from"}
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); apply() }
              }}
              aria-invalid={errorCode === "invalid-from" || undefined}
              aria-describedby={error ? id + "-error" : undefined}
              className="w-40"
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor={id + "-through"}>{t("common.historyPeriod.through", { defaultValue: "Through" })}</Label>
            <Input
              id={id + "-through"}
              type="date"
              value={through}
              onChange={(event) => setThrough(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); apply() }
              }}
              aria-invalid={errorCode === "invalid-through" || errorCode === "reversed" || undefined}
              aria-describedby={error ? id + "-error" : undefined}
              className="w-40"
            />
          </div>
          <Button type="button" variant="outline" onClick={apply} disabled={disabled}>
            {t("common.historyPeriod.apply", { defaultValue: "Apply dates" })}
          </Button>
          {error && <p id={id + "-error"} role="alert" className="w-full text-sm text-destructive">{error}</p>}
        </fieldset>
      )}
    </div>
  )
}
