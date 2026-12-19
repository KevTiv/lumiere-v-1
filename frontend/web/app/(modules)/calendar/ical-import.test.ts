import assert from "node:assert/strict"
import test from "node:test"
import { calendarSnapshotParams, MAX_ICS_BYTES, previewCalendarFile, visibleCalendarIndex } from "./ical-import"
import { calendarEventIcs } from "./ical-export"

const envelope = (contents: string) => `BEGIN:VCALENDAR\nVERSION:2.0\n${contents}\nEND:VCALENDAR`
const event = (uid: string, lines: string) => `BEGIN:VEVENT\nUID:${uid}\nSUMMARY:Close\n${lines}\nEND:VEVENT`
const dates = "DTSTART:20270314T120000Z\nDTEND:20270314T130000Z"

test("a private event exported from this calendar is recognized even though its title is redacted", async () => {
  const source = {
    id: "9007199254740995", start: "2027-03-14T12:00:00Z", stop: "2027-03-14T13:00:00Z",
    name: "Register review", privacy: "private", recurrency: false,
  }
  const file = calendarEventIcs(source, 42, "UTC", new Date())
  const preview = await previewCalendarFile(file!, "UTC")
  const item = preview!.events[0]
  assert.equal(visibleCalendarIndex([source], 42n)(item), true)
  assert.equal(visibleCalendarIndex([source], 43n)(item), false)
  assert.equal(visibleCalendarIndex([], 42n)(item), false)
})

test("preview unfolds RFC text, ignores private fields, and creates a private snapshot with a hashed UID", async () => {
  const ics = envelope(event("a", `${dates}
TRANSP:TRANSPARENT
ATTENDEE:mailto:employee@example.test
DESCRIPTION:private note
LOCATION:cash desk
BEGIN:VALARM
SUMMARY:Ignore alarm
END:VALARM`)).replace("SUMMARY:Close", "SUMMARY:Close\\, reg\n ister 1").replaceAll("\n", "\r\n")
  const preview = await previewCalendarFile("\uFEFF" + ics, "Africa/Kigali")
  assert.equal(preview?.events.length, 1)
  const params = calendarSnapshotParams(preview!.events[0])
  assert.equal(params.name, "Close, register 1")
  assert.equal(params.start.microsSinceUnixEpoch, BigInt(Date.UTC(2027, 2, 14, 12)) * 1000n)
  assert.equal(params.privacy, "private")
  assert.equal(params.showAs, "free")
  assert.equal(params.metadata, "ics:v1:ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb")
  assert.equal(params.location, undefined)
  assert.equal(params.description, undefined)
  assert.deepEqual(params.partnerIds, [])
})

test("all-day events use exclusive local day boundaries across DST with and without DTEND", async () => {
  const { events } = (await previewCalendarFile(envelope([
    event("a", "DTSTART;VALUE=DATE:20270314"),
    event("b", "DTSTART;VALUE=DATE:20271106\nDTEND;VALUE=DATE:20271108"),
  ].join("\n")), "America/New_York"))!
  assert.equal(events.length, 2)
  assert.equal(events[0].allday, true)
  assert.equal(events[0].start.toISOString(), "2027-03-14T05:00:00.000Z")
  assert.equal(events[0].stop.toISOString(), "2027-03-15T04:00:00.000Z")
  assert.equal(events[1].stop.getTime() - events[1].start.getTime(), 49 * 3600000)
})

test("respects common Outlook TZIDs, IANA zones and floating times and rejects DST gaps", async () => {
  const result = await previewCalendarFile(envelope([
    event("a", 'DTSTART;TZID="Eastern Standard Time":20270315T080000\nDTEND;TZID=America/New_York:20270315T090000'),
    event("b", "DTSTART:20270315T080000\nDTEND:20270315T090000"),
    event("c", "DTSTART;TZID=America/New_York:20270314T023000\nDTEND;TZID=America/New_York:20270314T040000"),
    event("d", "DTSTART;TZID=Local/Unknown:20270314T023000\nDTEND:20270314T040000Z"),
  ].join("\n")), "Africa/Kigali")
  assert.deepEqual(result?.events.map(row => row.start.toISOString()), ["2027-03-15T12:00:00.000Z", "2027-03-15T06:00:00.000Z"])
  assert.equal(result?.skipped.unsupported, 2)
})

test("cancellation, unsupported invitations, recurrence, conflicting revisions and duplicates cannot silently become copies", async () => {
  const cancelled = await previewCalendarFile(envelope("METHOD:CANCEL\n" + event("a", dates)), "UTC")
  assert.equal(cancelled?.events.length, 0)
  assert.equal(cancelled?.skipped.cancelled, 1)
  const mixed = await previewCalendarFile(envelope([
    event("a", dates), event("a", dates + "\nSTATUS:CANCELLED"),
    event("b", dates + "\nRRULE:FREQ=DAILY"),
    event("c", dates + "\nRECURRENCE-ID:20270314T120000Z"),
    event("d", dates + "\nSTATUS:TENTATIVE"),
    event("e", dates), event("f", dates),
  ].join("\n")), "UTC")
  assert.deepEqual(mixed?.skipped, { cancelled: 1, recurring: 2, duplicate: 2, unsupported: 1 })
  assert.equal(mixed?.events.length, 1)
  const first = mixed!.events[0]
  assert.equal(visibleCalendarIndex([{ name: "Changed", metadata: { some: first.sourceKey } }])(first), true)
  assert.equal(visibleCalendarIndex([{ name: first.name, start: first.start.toISOString(), stop: first.stop.toISOString() }])(first), true)
  assert.equal(visibleCalendarIndex([{ name: "Other", start: first.start.toISOString(), stop: first.stop.toISOString() }])(first), false)
})

test("malformed structures and oversized inputs fail closed, invalid intervals remain unavailable", async () => {
  for (const source of ["", "invalid", "x".repeat(MAX_ICS_BYTES + 1), envelope(event("a", dates)).replace("END:VEVENT", "END:VTODO"), envelope((event("a", dates) + "\n").repeat(301))]) {
    assert.equal(await previewCalendarFile(source, "UTC"), null)
  }
  const invalid = await previewCalendarFile(envelope([
    event("a", "DTSTART:20270230T100000Z\nDTEND:20270301T120000Z"),
    event("b", "DTSTART:20270220T100000Z\nDTEND:20270220T080000Z"),
    event("c", "DTSTART:20270220T100000Z\nDTEND;VALUE=DATE:20270222"),
    event("d", "DTSTART:20270220T100000Z"),
  ].join("\n")), "UTC")
  assert.equal(invalid?.skipped.unsupported, 4)
  assert.equal(invalid?.events.length, 0)
})
