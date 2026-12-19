import { zonedCalendarDay } from "@lumiere/erp-shared/calendar-timezone"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { eventDate, eventStateTag, eventText, type CalendarEventCells } from "./calendar-event"

function utc(date: Date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
}

function dateOnly(date: Date, zone: string) {
  return zonedCalendarDay(date, zone).replaceAll("-", "")
}

// RFC 5545 limits content lines to 75 octets, including continuation whitespace.
function foldedSummary(title: string) {
  const encoder = new TextEncoder()
  let text = ""
  let length = 0
  for (const char of "SUMMARY:" + title.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/[\\;,]/g, "\\$&")) {
    const bytes = encoder.encode(char).length
    if (length + bytes > 75) {
      text += "\r\n "
      length = 1
    }
    text += char
    length += bytes
  }
  return text
}

/** One authorized event only. Avoid copying operational notes, contacts, URLs or activity IDs. */
export function calendarEventIcs(event: CalendarEventCells, organizationId: number, zone: string, now: Date) {
  const id = parseStrictU64(event.id)
  const start = eventDate(event.start)
  const stop = eventDate(event.stop)
  if (!id || !start || !stop || stop < start || event.recurrency !== false || ["cancelled", "cancel"].includes(eventStateTag(event))) return null
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lumiere//Calendar//EN", "BEGIN:VEVENT",
    `UID:${organizationId}-${id}@calendar.lumiere`, `DTSTAMP:${utc(now)}`,
    "CLASS:PRIVATE",
    foldedSummary(event.privacy === "public" ? eventText(event.name) ?? "Busy" : "Private event"),
    (event.showAs ?? event.show_as) === "free" ? "TRANSP:TRANSPARENT" : "TRANSP:OPAQUE",
  ]
  if (event.allday) {
    // All-day intervals have an exclusive end. Preserve legacy equal-time entries as a single day.
    const last = zonedCalendarDay(stop > start ? new Date(stop.getTime() - 1) : start, zone)
    const next = new Date(last + "T00:00:00Z")
    next.setUTCDate(next.getUTCDate() + 1)
    lines.push("DTSTART;VALUE=DATE:" + dateOnly(start, zone), "DTEND;VALUE=DATE:" + dateOnly(next, "UTC"))
  } else {
    lines.push("DTSTART:" + utc(start))
    if (stop > start) lines.push("DTEND:" + utc(stop))
  }
  return [...lines, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n")
}
