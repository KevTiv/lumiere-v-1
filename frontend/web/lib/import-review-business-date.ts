import { isHistoryDate } from "@lumiere/erp-shared/history-period"
import { shiftHistoryDate } from "./history-data"
import type { ReviewBusinessDate, ReviewRow } from "./import-review-model"

type DatePart = "start" | "end" | "day"

const dateKeys = new Map<string, DatePart>([
  ["period_start", "start"],
  ["report_start", "start"],
  ["period_end", "end"],
  ["report_end", "end"],
  ["sale_date", "day"],
])

const dateLabels = new Map<string, DatePart>([
  ["report period start", "start"],
  ["period start", "start"],
  ["period start (yyyy-mm-dd)", "start"],
  ["report period end", "end"],
  ["period end", "end"],
  ["period end (yyyy-mm-dd)", "end"],
])

/** Preserve explicit calendar evidence. A fallback comes only from the
 * confirmed values of this revision, never the upload or review timestamp. */
export function reviewBusinessDate({
  source,
  state,
  values,
}: Pick<ReviewRow, "source" | "state" | "values">): ReviewBusinessDate | undefined {
  if (source.businessDate || state !== "confirmed") return source.businessDate
  const parts: Partial<Record<DatePart, string>> = {}
  for (const field of source.fields) {
    if (field.kind !== "text" && field.kind !== "date") continue
    const key = dateKeys.get(field.key)
    const label = dateLabels.get(field.label.trim().toLowerCase())
    const part = key ?? label
    if (!part) continue
    if (key && label && key !== label) return { precision: "invalid" }
    const value = values[field.key]
    if (value == null || value === "") continue
    if (parts[part] || !isHistoryDate(value)) return { precision: "invalid" }
    parts[part] = value
  }

  const { day, start, end } = parts
  if (!day && !start && !end) return undefined
  if (day && (start || end)) return { precision: "invalid" }
  const from = day ?? start
  const through = day ?? end
  if (!from || !through || from > through || through === "9999-12-31") {
    return { precision: "invalid" }
  }
  return {
    precision: from === through ? "day" : "interval",
    from,
    toExclusive: shiftHistoryDate(through, 1),
  }
}
