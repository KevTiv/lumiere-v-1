import { parseZonedCalendarInput, validCalendarTimezone, zonedCalendarDayStart } from "@lumiere/erp-shared/calendar-timezone"
import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { toCreateCalendarEventParams } from "../../../lib/calendar-create-params"
import { eventMicros } from "./calendar-event"

export const MAX_ICS_BYTES = 1024 * 1024
const MAX_EVENTS = 300

// Common Windows timezones in Outlook exports with their default CLDR regions.
const windowsZones = new Map([
  ["Eastern Standard Time", "America/New_York"], ["Central Standard Time", "America/Chicago"],
  ["Mountain Standard Time", "America/Denver"], ["Pacific Standard Time", "America/Los_Angeles"],
  ["South Africa Standard Time", "Africa/Johannesburg"], ["E. Africa Standard Time", "Africa/Nairobi"],
  ["GMT Standard Time", "Europe/London"], ["W. Europe Standard Time", "Europe/Berlin"],
])

type Field = { value: string; params: string[] }
type RecordFields = Map<string, Field>
export type CalendarSnapshot = {
  sourceKey: string
  localOrigin?: string
  name: string
  start: Date
  stop: Date
  allday: boolean
  free: boolean
}

type Skip = "cancelled" | "recurring" | "duplicate" | "unsupported"
type Preview = { events: CalendarSnapshot[]; skipped: Record<Skip, number> }

function parameter(field: Field, key: string) {
  const part = field.params.find(value => value.toUpperCase().startsWith(key + "="))
  return part?.slice(key.length + 1).replace(/^"(.*)"$/, "$1")
}

// Preserve date-only boundaries in the user's display timezone. RFC 5545 DTEND is exclusive.
function instant(field: Field, timeZone: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(field.value)
  if (!match) return null
  const [, year, month, day, hour, minute, second, utc] = match
  const date = `${year}-${month}-${day}`
  const tzid = parameter(field, "TZID")
  const kind = parameter(field, "VALUE")?.toUpperCase()
  if (!hour) {
    if (tzid != null || (kind && kind !== "DATE")) return null
    // Validate before searching for the first valid wall time on a DST transition.
    const utcDay = new Date(date + "T00:00:00Z")
    if (!Number.isFinite(utcDay.getTime()) || !utcDay.toISOString().startsWith(date)) return null
    return zonedCalendarDayStart(date, timeZone)
  }
  if ((utc && tzid != null) || (kind && kind !== "DATE-TIME")) return null
  const zone = utc ? "UTC" : tzid == null ? timeZone : windowsZones.get(tzid) ?? tzid
  return parseZonedCalendarInput(`${date}T${hour}:${minute}:${second}`, zone)
}

function nextCalendarDay(start: Field, timeZone: string) {
  const { value } = start
  const next = new Date(0)
  next.setUTCFullYear(+value.slice(0, 4), +value.slice(4, 6) - 1, +value.slice(6, 8) + 1)
  return zonedCalendarDayStart(next.toISOString().slice(0, 10), timeZone)
}

// Unfold before splitting. Read VEVENT properties only, ignoring nested VALARM, attachments,
// attendee fields and alarm text. Never follow URLs or execute provider invitations.
function readRecords(source: string) {
  const stack: string[] = []
  const records: RecordFields[] = []
  let method = ""
  let calendarSeen = false
  let fields: RecordFields | undefined
  for (const line of source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n")) {
    if (!line) continue
    const separator = line.indexOf(":")
    if (separator <= 0) return null
    const [property, ...params] = line.slice(0, separator).split(";")
    const key = property.toUpperCase()
    const value = line.slice(separator + 1)
    if (key === "BEGIN") {
      const component = value.toUpperCase()
      if (stack.length === 0) {
        if (calendarSeen || component !== "VCALENDAR") return null
        calendarSeen = true
      }
      if (component === "VEVENT") {
        if (stack.length !== 1 || records.length >= MAX_EVENTS) return null
        fields = new Map()
        records.push(fields)
      }
      stack.push(component)
    } else if (key === "END") {
      if (stack.pop() !== value.toUpperCase()) return null
      if (stack.length < 2) fields = undefined
    } else if (stack.length === 0) {
      return null
    } else if (stack.length === 1 && key === "METHOD") {
      if (method) return null
      method = value.toUpperCase()
    } else if (fields && stack.length === 2) {
      if (fields.has(key) && ["UID", "DTSTART", "DTEND", "SUMMARY", "STATUS"].includes(key)) return null
      fields.set(key, { value, params })
    }
  }
  return stack.length || !records.length ? null : { method, records }
}

async function sourceKey(uid: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uid))
  return "ics:v1:" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

function eventKey(name: string, start: number, stop: number) {
  return JSON.stringify([name.trim(), start, stop])
}

export function visibleCalendarIndex(rows: readonly { id?: unknown; name?: unknown; start?: unknown; stop?: unknown; metadata?: unknown }[], orgId?: bigint) {
  const keys = new Set<string>()
  for (const row of rows) {
    if (orgId && row.id != null) keys.add(`${orgId}-${row.id}@calendar.lumiere`)
    const metadata = unwrapSome(row.metadata)
    if (typeof metadata === "string" && metadata.startsWith("ics:v1:")) keys.add(metadata)
    if (typeof row.name === "string") keys.add(eventKey(row.name, eventMicros(row.start), eventMicros(row.stop)))
  }
  return (event: CalendarSnapshot) => keys.has(event.sourceKey) ||
    (event.localOrigin != null && keys.has(event.localOrigin)) ||
    keys.has(eventKey(event.name, event.start.getTime() * 1000, event.stop.getTime() * 1000))
}

/** A conservative one-time snapshot. Reject the entire file if its component structure is broken. */
export async function previewCalendarFile(source: string, timeZone: string): Promise<Preview | null> {
  if (source.length > MAX_ICS_BYTES || !validCalendarTimezone(timeZone) || source.includes("\0") || source.includes("\uFFFD")) return null
  const parsed = readRecords(source)
  if (!parsed) return null
  const { records, method } = parsed
  const skipped = { cancelled: 0, recurring: 0, duplicate: 0, unsupported: 0 }
  const events: CalendarSnapshot[] = []
  const uids = new Map<string, number>()
  const seen = new Set<string>()
  // A second record with the same UID may supersede or cancel the first. Never choose by file order.
  for (const fields of records) {
    const uid = fields.get("UID")?.value
    if (uid) uids.set(uid, (uids.get(uid) ?? 0) + 1)
  }
  for (const fields of records) {
    const uid = fields.get("UID")?.value
    const status = fields.get("STATUS")?.value.toUpperCase()
    if (method === "CANCEL" || status === "CANCELLED") { skipped.cancelled++; continue }
    if (["RRULE", "EXRULE", "RECURRENCE-ID", "RDATE", "EXDATE"].some(key => fields.has(key))) {
      skipped.recurring++
      continue
    }
    if (uid && (uids.get(uid) ?? 0) > 1) { skipped.duplicate++; continue }
    const name = fields.get("SUMMARY")?.value.replace(/\\([\\,;nN])/g, (_, c: string) => c.toLowerCase() === "n" ? " " : c).trim()
    const from = fields.get("DTSTART")
    const to = fields.get("DTEND")
    if (!uid?.trim() || !name || name.length > 512 || !from || fields.has("DURATION")
      || !["", "PUBLISH", "REQUEST"].includes(method) || (status && status !== "CONFIRMED")) {
      skipped.unsupported++
      continue
    }
    const allday = from.value.length === 8
    const start = instant(from, timeZone)
    const stop = to ? instant(to, timeZone) : start && allday ? nextCalendarDay(from, timeZone) : null
    if (!start || !stop || stop <= start || (to && allday !== (to.value.length === 8))) {
      skipped.unsupported++
      continue
    }
    const key = eventKey(name, start.getTime(), stop.getTime())
    if (seen.has(key)) { skipped.duplicate++; continue }
    seen.add(key)
    // Lumière exports redact private titles. Match the originating ID if it is visible in this scope.
    const localOrigin = /^\d+-\d+@calendar\.lumiere$/.test(uid) ? uid : undefined
    events.push({ sourceKey: await sourceKey(uid), localOrigin, name, start, stop, allday, free: fields.get("TRANSP")?.value.toUpperCase() === "TRANSPARENT" })
  }
  return { events, skipped }
}

export function calendarSnapshotParams(event: CalendarSnapshot) {
  const params = toCreateCalendarEventParams({
    name: event.name, start: event.start.toISOString(), stop: event.stop.toISOString(),
    allday: event.allday, privacy: "private",
  })
  if (!params) throw new Error("Invalid event interval")
  return { ...params, metadata: event.sourceKey, showAs: event.free ? "free" : "busy" }
}
