import {
  previousHistoryPeriod,
  resolveHistoryPeriod,
  type HistoryPeriod,
  type HistoryPeriodOptions,
} from "@lumiere/erp-shared/history-period"

export type { TimeRangeValue } from "../pages/dashboard-header"

type RangeOptions = Omit<HistoryPeriodOptions, "now"> | string

/** Numeric compatibility for local filters only. Use serializeHistoryBounds for API requests. */
export function timeRangeToMs(
  range: HistoryPeriod,
  now: Date = new Date(),
  options: RangeOptions = {},
): { startMs: number; endMs: number } {
  const bounds = resolveHistoryPeriod(range, { ...(typeof options === "string" ? { timeZone: options } : options), now })
  return { startMs: bounds.startMs ?? -Infinity, endMs: bounds.endMs ?? Infinity }
}

export function previousPeriodMs(
  range: HistoryPeriod,
  now?: Date,
  options: RangeOptions = {},
): { startMs: number; endMs: number } | undefined {
  if (range === "all") return undefined
  const settings = typeof options === "string" ? { timeZone: options } : options
  const previous = previousHistoryPeriod(resolveHistoryPeriod(range, { ...settings, now }), settings.timeZone)
  return previous?.startMs != null && previous.endMs != null
    ? { startMs: previous.startMs, endMs: previous.endMs }
    : undefined
}

export function percentChange(current: number, previous: number): number | undefined {
  if (previous === 0) return undefined
  return ((current - previous) / previous) * 100
}

export function isTimestampInRange(ms: number, startMs: number, endMs: number): boolean {
  return Number.isFinite(ms) && ms >= startMs && ms < endMs
}

interface ActivityDates {
  writeDate?: unknown
  write_date?: unknown
  createDate?: unknown
  create_date?: unknown
}

/** CRM, HR and Sales use the last edit, falling back to creation, for activity KPIs.
 * Their legacy numeric fields can be milliseconds or microseconds. The module history
 * filters have separate, explicitly declared timestamp units and business date fields.
 */
function lastActivityMs(row: ActivityDates): number {
  const raw = row.writeDate ?? row.write_date ?? row.createDate ?? row.create_date
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n > 1e15 ? n / 1000 : n
}

/** Capture one clock reading so the two ranges stay adjacent across midnight. */
export function dashboardActivityRanges(period: HistoryPeriod, now = new Date()) {
  const { startMs, endMs } = timeRangeToMs(period, now)
  const previousRange = previousPeriodMs(period, now)
  return {
    startMs,
    endMs,
    previousRange,
    inCurrentRange: (row: ActivityDates) =>
      isTimestampInRange(lastActivityMs(row), startMs, endMs),
    inPreviousRange: (row: ActivityDates) =>
      previousRange != null && isTimestampInRange(lastActivityMs(row), previousRange.startMs, previousRange.endMs),
  }
}
