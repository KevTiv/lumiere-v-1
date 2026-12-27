"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./select"
import { Switch } from "./switch"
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

function isFullCalendarQuarter(from: string, through: string): boolean {
  const start = isoToUtcDate(from)
  const end = isoToUtcDate(through)
  if (start.getUTCDate() !== 1 || start.getUTCMonth() % 3 !== 0) return false
  const endMonth = start.getUTCMonth() + 2
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), endMonth + 1, 0))
  return start.getUTCFullYear() === end.getUTCFullYear()
    && end.getUTCMonth() === endMonth
    && end.getUTCDate() === lastDay.getUTCDate()
}

function isFullCalendarYear(from: string, through: string): boolean {
  const start = isoToUtcDate(from)
  const end = isoToUtcDate(through)
  return start.getUTCFullYear() === end.getUTCFullYear()
    && start.getUTCMonth() === 0
    && start.getUTCDate() === 1
    && end.getUTCMonth() === 11
    && end.getUTCDate() === 31
}

type CalendarQuickPreset = "cal:week" | "cal:month" | "cal:quarter"

const CALENDAR_QUICK_PRESETS: readonly CalendarQuickPreset[] = ["cal:week", "cal:month", "cal:quarter"]

function resolveCalendarQuickPreset(
  preset: CalendarQuickPreset,
  todayIso: string,
): { kind: "custom"; from: string; through: string } {
  const today = isoToUtcDate(todayIso)
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth()
  if (preset === "cal:week") {
    const offsetFromMonday = (today.getUTCDay() + 6) % 7
    const monday = new Date(today.getTime())
    monday.setUTCDate(monday.getUTCDate() - offsetFromMonday)
    const sunday = new Date(monday.getTime())
    sunday.setUTCDate(sunday.getUTCDate() + 6)
    return { kind: "custom", from: utcDateToIso(monday), through: utcDateToIso(sunday) }
  }
  if (preset === "cal:month") {
    const start = new Date(Date.UTC(year, month, 1))
    const end = new Date(Date.UTC(year, month + 1, 0))
    return { kind: "custom", from: utcDateToIso(start), through: utcDateToIso(end) }
  }
  const qStartMonth = Math.floor(month / 3) * 3
  const start = new Date(Date.UTC(year, qStartMonth, 1))
  const end = new Date(Date.UTC(year, qStartMonth + 3, 0))
  return { kind: "custom", from: utcDateToIso(start), through: utcDateToIso(end) }
}

function matchCalendarQuickPreset(
  value: HistoryPeriod,
  todayIso: string,
): CalendarQuickPreset | null {
  if (typeof value !== "object") return null
  for (const preset of CALENDAR_QUICK_PRESETS) {
    const resolved = resolveCalendarQuickPreset(preset, todayIso)
    if (resolved.from === value.from && resolved.through === value.through) return preset
  }
  return null
}

function formatCustomWindowLabel(from: string, through: string): string {
  if (isFullCalendarYear(from, through)) {
    return String(isoToUtcDate(from).getUTCFullYear())
  }
  if (isFullCalendarQuarter(from, through)) {
    const dt = isoToUtcDate(from)
    return `Q${Math.floor(dt.getUTCMonth() / 3) + 1} ${dt.getUTCFullYear()}`
  }
  if (isFullCalendarMonth(from, through)) {
    const dt = isoToUtcDate(from)
    return new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "short", year: "numeric" }).format(dt)
  }
  return from === through ? from : `${from} – ${through}`
}

export function stepHistoryWindow(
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
  if (value === "ytd" || isFullCalendarYear(current.from, current.through)) {
    const year = isoToUtcDate(current.from).getUTCFullYear() + direction
    nextFrom = `${String(year).padStart(4, "0")}-01-01`
    nextThrough = `${String(year).padStart(4, "0")}-12-31`
  } else if (isFullCalendarQuarter(current.from, current.through)) {
    const start = isoToUtcDate(current.from)
    const shiftedStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + direction * 3, 1))
    const shiftedEnd = new Date(Date.UTC(shiftedStart.getUTCFullYear(), shiftedStart.getUTCMonth() + 3, 0))
    nextFrom = utcDateToIso(shiftedStart)
    nextThrough = utcDateToIso(shiftedEnd)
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

const calendarQuickLabels: Record<CalendarQuickPreset, { key: string; defaultValue: string }> = {
  "cal:week": { key: "thisWeek", defaultValue: "This week" },
  "cal:month": { key: "thisMonth", defaultValue: "This month" },
  "cal:quarter": { key: "thisQuarter", defaultValue: "This quarter" },
}

const ROLLING_PRESETS: readonly HistoryPreset[] = ["7d", "30d", "90d", "180d"]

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
  /** Show an optional toggle to compare the current window against the previous period. */
  showCompare?: boolean
  compare?: boolean
  onCompareChange?: (enabled: boolean) => void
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
  showCompare = false,
  compare = false,
  onCompareChange,
  className,
}: HistoryPeriodSelectProps) {
  const { t } = useTranslation()
  const id = useId()
  const valueKey = serializeHistoryPeriod(value)
  const todayIso = useMemo(
    () => historyPeriodDates("today", { timeZone }).through ?? utcDateToIso(new Date()),
    [timeZone],
  )
  const matchedCalendarPreset = useMemo(
    () => matchCalendarQuickPreset(value, todayIso),
    [value, todayIso],
  )
  const steppedRef = useRef(false)
  const [customEditing, setCustomEditing] = useState(typeof value === "object" && matchedCalendarPreset == null)
  const [from, setFrom] = useState(typeof value === "object" ? value.from : "")
  const [through, setThrough] = useState(typeof value === "object" ? value.through : "")
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    const selected = parseHistoryPeriod(valueKey)
    if (!selected) return
    const isMatchedCalendar = matchCalendarQuickPreset(selected, todayIso) != null
    const wasStepped = steppedRef.current
    steppedRef.current = false
    setCustomEditing(typeof selected === "object" && !isMatchedCalendar && !wasStepped)
    setFrom(typeof selected === "object" ? selected.from : "")
    setThrough(typeof selected === "object" ? selected.through : "")
    setSubmitted(false)
  }, [valueKey, todayIso])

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
    return value.through < todayIso
  }, [value, todayIso])

  const step = useCallback((direction: -1 | 1) => {
    if (disabled) return
    const target = direction < 0 ? prevWindow : nextWindow
    if (target) {
      steppedRef.current = true
      onChange(target)
    }
  }, [disabled, nextWindow, onChange, prevWindow])

  useEffect(() => {
    if (!enableShortcuts || disabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = (document.activeElement as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (document.activeElement as HTMLElement | null)?.isContentEditable) return
      if (event.key === "[") {
        if (prevWindow) {
          event.preventDefault()
          steppedRef.current = true
          onChange(prevWindow)
        }
      } else if (event.key === "]") {
        if (nextWindow) {
          event.preventDefault()
          steppedRef.current = true
          onChange(nextWindow)
        }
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

  const selectValue = customEditing
    ? "custom"
    : typeof value === "string"
      ? value
      : matchedCalendarPreset ?? "custom"
  const customSteppedDisplay =
    typeof value === "object" && !customEditing && matchedCalendarPreset == null
      ? formatCustomWindowLabel(value.from, value.through)
      : undefined
  const compareDisabled = disabled || value === "all"

  return (
    <div className={cn("flex max-w-full flex-wrap items-end gap-2", className)}>
      <ButtonGroup className="min-w-0 max-w-full">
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
          value={selectValue}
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
            } else if (CALENDAR_QUICK_PRESETS.includes(next as CalendarQuickPreset)) {
              setCustomEditing(false)
              onChange(resolveCalendarQuickPreset(next as CalendarQuickPreset, todayIso))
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
            className="h-8 w-[9.5rem] min-w-0 max-w-full gap-1.5 rounded-none border-ctl-border bg-card px-2.5 text-[13px] font-medium"
            aria-label={label ?? t("common.historyPeriod.label", { defaultValue: "Date range" })}
          >
            <Calendar className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            {customSteppedDisplay ? (
              <span className="line-clamp-1">{customSteppedDisplay}</span>
            ) : (
              <SelectValue />
            )}
            {isHistorical ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-warning"
                title={t("common.historyPeriod.historicalIndicator", { defaultValue: "Viewing a previous period" })}
                aria-hidden="true"
              />
            ) : null}
          </SelectTrigger>
          <SelectContent align="end">
            <SelectGroup>
              <SelectLabel className="py-1 pl-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {t("common.historyPeriod.calendarGroup", { defaultValue: "Calendar" })}
              </SelectLabel>
              <SelectItem value="today">
                {t(`common.historyPeriod.${presetLabels.today.key}`, { defaultValue: presetLabels.today.defaultValue })}
              </SelectItem>
              {CALENDAR_QUICK_PRESETS.map((preset) => (
                <SelectItem key={preset} value={preset}>
                  {t(`common.historyPeriod.${calendarQuickLabels[preset].key}`, { defaultValue: calendarQuickLabels[preset].defaultValue })}
                </SelectItem>
              ))}
              <SelectItem value="ytd">
                {t(`common.historyPeriod.${presetLabels.ytd.key}`, { defaultValue: presetLabels.ytd.defaultValue })}
              </SelectItem>
              <SelectItem value="all">
                {t(`common.historyPeriod.${presetLabels.all.key}`, { defaultValue: presetLabels.all.defaultValue })}
              </SelectItem>
            </SelectGroup>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel className="py-1 pl-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {t("common.historyPeriod.rollingGroup", { defaultValue: "Rolling" })}
              </SelectLabel>
              {ROLLING_PRESETS.map((preset) => (
                <SelectItem key={preset} value={preset}>
                  {t(`common.historyPeriod.${presetLabels[preset].key}`, { defaultValue: presetLabels[preset].defaultValue })}
                </SelectItem>
              ))}
            </SelectGroup>
            <SelectSeparator />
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
      {showCompare ? (
        <div
          className={cn(
            "inline-flex h-8 pointer-coarse:min-h-11 items-center gap-2 rounded-md border border-ctl-border bg-card px-2.5 text-xs font-medium",
            compareDisabled && "opacity-50",
          )}
          title={
            value === "all"
              ? t("common.historyPeriod.compareUnavailable", { defaultValue: "Select a bounded period to compare" })
              : t("common.historyPeriod.compareHint", { defaultValue: "Compare with previous period" })
          }
        >
          <Switch
            id={id + "-compare"}
            size="sm"
            checked={Boolean(compare) && value !== "all"}
            disabled={compareDisabled}
            aria-labelledby={id + "-compare-label"}
            onCheckedChange={(checked) => onCompareChange?.(checked)}
            data-testid="history-period-compare"
          />
          <Label
            id={id + "-compare-label"}
            htmlFor={id + "-compare"}
            className={cn("text-xs font-medium whitespace-nowrap", !compareDisabled && "cursor-pointer")}
          >
            {t("common.historyPeriod.compare", { defaultValue: "Compare" })}
          </Label>
        </div>
      ) : null}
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
