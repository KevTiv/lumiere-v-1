import assert from "node:assert/strict"
import test from "node:test"
import { calendarEventIcs } from "./ical-export"

const now = new Date("2026-01-03T08:00:00Z")
const event = { id: "1", name: "Meeting", start: now, stop: new Date("2026-01-03T09:00:00Z"), state: "confirmed", privacy: "public", recurrency: false }

test("timed ICS files use UTC, fold UTF-8 safely and escape untrusted names", () => {
  const ics = calendarEventIcs({ ...event, name: "Title, ; \\\r\nATTENDEE:x" + "🎒".repeat(40) }, 7, "UTC", now)!
  assert.match(ics, /DTSTART:20260103T080000Z\r\nDTEND:20260103T090000Z/)
  assert.match(ics, /SUMMARY:Title\\, \\; \\\\ ATTENDEE:x/)
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"))
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75)
  assert.equal(ics.includes("\r\nATTENDEE"), false)
})

test("private title, attendees and evidence stay out of exported files", () => {
  const ics = calendarEventIcs({ ...event, name: "Sensitive", privacy: "private", description: "lumiere:activity-block:v1:4", location: "Home" }, 7, "UTC", now)!
  assert.doesNotMatch(ics, /Sensitive|activity-block|Home/)
  assert.equal(calendarEventIcs({ ...event, recurrency: true }, 7, "UTC", now), null)
  assert.equal(calendarEventIcs({ ...event, state: "cancelled" }, 7, "UTC", now), null)
})

test("all-day exports keep exclusive local dates across daylight saving and same-time legacy rows", () => {
  const allDay = { ...event, allday: true, start: "2026-03-08T05:00:00Z", stop: "2026-03-09T04:00:00Z" }
  for (const stop of [allDay.stop, allDay.start]) {
    const ics = calendarEventIcs({ ...allDay, stop }, 7, "America/New_York", now)!
    assert.match(ics, /DTSTART;VALUE=DATE:20260308\r\nDTEND;VALUE=DATE:20260309/)
  }
})
