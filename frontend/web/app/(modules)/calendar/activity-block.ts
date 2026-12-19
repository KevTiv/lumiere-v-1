import { parseZonedCalendarInput, zonedCalendarDay, zonedCalendarInput } from "@lumiere/erp-shared/calendar-timezone"
import { optionalIdentityFromForm } from "@lumiere/erp-shared/create-params-helpers"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { overlapsBusyTime, type TimeRange } from "../../../lib/calendar-plan"
import { toCreateCalendarEventParams } from "../../../lib/calendar-create-params"
import { identityKey, myOpenActivities, type ActivityWorkRow } from "../crm/my-activities"
import { eventDate, eventStateTag, eventText, type CalendarEventCells } from "./calendar-event"

export type PlannerActivity = ActivityWorkRow & { summary?: string }
export { overlapsBusyTime, type TimeRange }

// The authorized calendar projection includes description, but not metadata.
// Treat the marker only as a reference. Resolve its activity from the user's own read.
const marker = "lumiere:activity-block:v1:"

export function blockActivityId(event: Pick<CalendarEventCells, "description">): string | undefined {
  const value = eventText(event.description)
  if (!value?.startsWith(marker)) return
  const id = parseStrictU64(value.slice(marker.length))
  return id && value === marker + id ? String(id) : undefined
}

export function plannableActivities(rows: readonly PlannerActivity[], identity: string): PlannerActivity[] {
  return myOpenActivities(rows, identity).filter(row =>
    Boolean(parseStrictU64(row.id)) && !["cancel", "cancelled"].includes(eventStateTag(row)))
}

export function activityBlockParams(id: string, identity: string, range: TimeRange) {
  const activityId = parseStrictU64(id)
  const owner = identityKey(identity)
  if (!activityId || id !== String(activityId) || !/^[a-f0-9]{64}$/.test(owner) || range.start >= range.stop) return null
  const userId = optionalIdentityFromForm(owner)
  const params = toCreateCalendarEventParams({
    name: "Work review",
    description: marker + id,
    privacy: "private",
    start: range.start.toISOString(),
    stop: range.stop.toISOString(),
  }, "UTC")
  return params && userId ? { ...params, userId } : null
}

export function ownedBlocks(rows: readonly CalendarEventCells[], identity: string, activityId: string): CalendarEventCells[] {
  return rows.filter(row => blockActivityId(row) === activityId
    && identityKey(row.userId ?? row.user_id) === identityKey(identity)
    && !["cancel", "cancelled"].includes(eventStateTag(row)))
}

export function busyRanges(rows: readonly CalendarEventCells[], identity: string, movingId?: string): TimeRange[] | null {
  const result: TimeRange[] = []
  for (const row of rows) {
    if (movingId && String(row.id) === movingId) continue
    const owner = identityKey(row.userId ?? row.user_id)
    if (row.userId === null || row.user_id === null) continue
    if (owner && owner !== identityKey(identity)) continue
    if (["cancel", "cancelled"].includes(eventStateTag(row)) || eventText(row.showAs ?? row.show_as)?.toLowerCase() === "free") continue
    const start = eventDate(row.start)
    const stop = eventDate(row.stop)
    if (!start || !stop || stop < start) return null
    result.push({ start, stop })
  }
  return result
}

export function blockRange(day: string, time: string, minutes: number, zone: string): TimeRange | null {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return null
  const start = parseZonedCalendarInput(`${day}T${time}`, zone)
  return start ? { start, stop: new Date(start.getTime() + minutes * 60_000) } : null
}

/** Suggestions cover local daytime hours. A manual start outside this range is allowed. */
export function suggestStarts(day: string, minutes: number, zone: string, busy: TimeRange[], now: Date): string[] {
  const start = blockRange(day, "08:00", minutes, zone)?.start
  const end = parseZonedCalendarInput(`${day}T17:00`, zone)
  if (!start || !end || day < zonedCalendarDay(now, zone)) return []
  const times: string[] = []
  const duration = minutes * 60_000
  let next = now.getTime()
  for (let t = start.getTime(); t + duration <= end.getTime() && times.length < 3; t += 15 * 60_000) {
    if (t < next) continue
    const range = { start: new Date(t), stop: new Date(t + duration) }
    if (!overlapsBusyTime(range, busy)) {
      times.push(zonedCalendarInput(range.start, zone).slice(11))
      next = t + duration
    }
  }
  return times
}
