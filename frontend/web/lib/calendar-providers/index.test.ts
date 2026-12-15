import assert from "node:assert/strict"
import test from "node:test"
import { calendarProvider, CalendarProviderError, type CalendarCredentials } from "./index"

const day = { start: "2027-03-04T00:00:00.000Z", stop: "2027-03-05T00:00:00.000Z" }
const slot = { start: "2027-03-04T12:00:00.000Z", stop: "2027-03-04T12:30:00.000Z" }
const moved = { start: "2027-03-04T14:00:00.000Z", stop: "2027-03-04T14:30:00.000Z" }
const oauth = { clientId: "client", clientSecret: "private secret", refreshToken: "refresh" }
const dav = {
  provider: "icloud" as const, username: "test@example.test", appPassword: "password",
  calendarUrl: "https://p11-caldav.icloud.com/1234/calendars/home/", timeZone: "Africa/Kigali",
}
const key = "session-314159"
const auth = () => Response.json({ access_token: "example" })
const failed = (code: string) => (error: unknown) =>
  error instanceof CalendarProviderError && error.code === code && error.message === code

function fixture(config: CalendarCredentials, reply: (url: URL, options: RequestInit) => Response) {
  const calls: { url: URL; method: string; headers: Headers; body: string }[] = []
  const adapter = calendarProvider(config, async (input, options) => {
    const url = new URL(String(input))
    const init = options ?? {}
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    calls.push({ url, method: init.method!, headers: new Headers(init.headers), body: String(init.body ?? "") })
    if (url.pathname.endsWith("/token")) return auth()
    return reply(url, init)
  })
  return { adapter, calls }
}

for (const provider of ["google", "microsoft"] as const) {
  test(provider + " reuses a private event, moves only the time with a precondition and verifies ownership before deleting", async () => {
    const google = provider === "google"
    let record: Record<string, unknown> | null = null
    let revision = 1
    const etag = () => (google ? "" : "W/") + '"' + revision + '"'
    const { adapter, calls } = fixture({ provider, ...oauth }, (url, options) => {
      if (options.method === "GET" && url.pathname.endsWith("/events")) {
        return Response.json({ value: record ? [{ id: record.id }] : [] })
      }
      if (options.method === "POST") {
        if (record) return new Response(null, { status: 409 })
        record = {
          ...JSON.parse(String(options.body)), ...(google ? { status: "confirmed" }
            : { id: "graphId=", isCancelled: false, isOrganizer: true, type: "singleInstance", isAllDay: false }), attendees: [],
        }
        return Response.json(record, { status: 201 })
      }
      if (!record) return new Response(null, { status: 404 })
      if (options.method === "PATCH") {
        Object.assign(record, JSON.parse(String(options.body)))
        revision++
      }
      if (options.method === "DELETE") {
        record = null
        return new Response(null, { status: 204 })
      }
      return Response.json({ ...record, [google ? "etag" : "@odata.etag"]: etag() })
    })
    const original = await adapter.create(key, slot)
    assert.equal(original.version, etag())
    assert.equal(original.start, slot.start)
    assert.deepEqual(await adapter.create(key, slot), original)
    const creation = calls.find(call => call.method === "POST" && call.url.pathname.endsWith("/events"))!
    const body = JSON.parse(creation.body)
    assert.equal(body.visibility ?? body.sensitivity, "private")
    assert.equal(body.summary ?? body.subject, "Work review")
    assert.equal(body.attendees, undefined)
    assert(!creation.body.includes(key))
    assert.equal(creation.headers.get("authorization"), "Bearer example")
    assert.equal(calls[0].url.hostname, google ? "oauth2.googleapis.com" : "login.microsoftonline.com")
    assert.equal(new URLSearchParams(calls[0].body).get("refresh_token"), "refresh")
    assert.equal(calls.filter(call => call.url.pathname.endsWith("/token")).length, 1)
    if (!google) {
      assert.match(body.transactionId, /^[0-9a-f]{64}$/)
      assert.equal(calls.filter(call => call.method === "POST" && call.url.pathname.endsWith("/events")).length, 1)
    }
    await assert.rejects(adapter.remove("another", original.id, original.version), failed("conflict"))
    await assert.rejects(adapter.move(key, original.id, '"stale"', moved), failed("conflict"))
    const updated = await adapter.move(key, original.id, original.version, moved)
    assert.equal(updated.start, moved.start)
    assert.notEqual(updated.version, original.version)
    const patch = calls.filter(call => call.method === "PATCH")
    assert.equal(patch.length, 1)
    assert.deepEqual(Object.keys(JSON.parse(patch[0].body)).sort(), ["end", "start"])
    assert.equal(patch[0].headers.get("if-match"), original.version)
    Object.assign(record!, { attendees: [{ email: "private@example.test" }] })
    await assert.rejects(adapter.remove(key, updated.id, updated.version), failed("conflict"))
    assert(!calls.some(call => call.method === "DELETE"))
    Object.assign(record!, { attendees: [] })
    await adapter.remove(key, updated.id, updated.version)
    assert.equal(calls.at(-1)?.headers.get("if-match"), updated.version)
    assert.equal(await adapter.get(key, updated.id), null)
  })
}

test("Google freeBusy clips and merges intervals while failing closed on a calendar error", async () => {
  const { adapter, calls } = fixture({ ...oauth, provider: "google" }, () => Response.json({
    calendars: { primary: { busy: [
      { start: slot.start, end: slot.stop },
      { start: "2027-03-03T22:00:00Z", end: slot.start },
    ] } },
  }))
  assert.deepEqual(await adapter.busy(day), [{ start: day.start, stop: slot.stop }])
  assert.equal(calls.at(-1)?.url.pathname, "/calendar/v3/freeBusy")
  const bad = fixture({ ...oauth, provider: "google" }, () => Response.json({
    calendars: { primary: { busy: [], errors: [{ reason: "notFound" }] } },
  }))
  await assert.rejects(bad.adapter.busy(day), failed("unavailable"))
})

test("Microsoft uses scoped calendar views and never forwards tokens to a foreign next page", async () => {
  const config = { ...oauth, provider: "microsoft" as const, calendarId: "secondary" }
  const time = (value: string) => ({ dateTime: value.slice(0, -1), timeZone: "UTC" })
  const event = { start: time(slot.start), end: time(slot.stop), showAs: "busy", isCancelled: false, subject: "private" }
  const { adapter, calls } = fixture(config, url => Response.json(url.searchParams.has("cursor") ? { value: [event] } : {
    value: [{ ...event, isCancelled: true }, { ...event, showAs: "free" }],
    "@odata.nextLink": url.origin + url.pathname + "?cursor=next",
  }))
  assert.deepEqual(await adapter.busy(day), [slot])
  assert.equal(calls[1].url.pathname, "/v1.0/me/calendars/secondary/calendarView")
  assert.equal(calls[2].url.search, "?cursor=next")
  const bad = fixture(config, () => Response.json({ value: [], "@odata.nextLink": "https://other.invalid/private" }))
  await assert.rejects(bad.adapter.busy(day), failed("unavailable"))
  assert.equal(bad.calls.length, 2)
})

test("CalDAV uses conditional writes, retains local annotations and blocks unowned deletes", async () => {
  let raw = ""
  let version = 1
  const { adapter, calls } = fixture(dav, (_url, init) => {
    if (init.method === "PUT") {
      if (raw && new Headers(init.headers).has("if-none-match")) return new Response(null, { status: 412 })
      raw = String(init.body)
      version++
      return new Response(null, { status: 201 })
    }
    if (init.method === "DELETE") {
      raw = ""
      return new Response(null, { status: 204 })
    }
    return raw ? new Response(raw, { headers: { etag: '"' + version + '"' } }) : new Response(null, { status: 404 })
  })
  const event = await adapter.create(key, slot)
  assert.equal(calls[0].headers.get("if-none-match"), "*")
  assert.match(calls[0].headers.get("authorization")!, /^Basic /)
  assert.match(raw, /CLASS:PRIVATE/)
  assert.match(raw, /TRANSP:OPAQUE/)
  assert(!raw.includes(key))
  assert.deepEqual(await adapter.create(key, slot), event)
  await assert.rejects(adapter.move(key, event.id, '"stale"', moved), failed("conflict"))
  raw = raw.replace("END:VEVENT", "DESCRIPTION:Reserved\r\nEND:VEVENT")
  const changed = await adapter.move(key, event.id, event.version, moved)
  assert.equal(changed.start, moved.start)
  assert.match(raw, /DESCRIPTION:Reserved/)
  assert.equal(calls.filter(call => call.method === "PUT").at(-1)?.headers.get("if-match"), event.version)
  const prior = raw
  raw = raw.replace("END:VEVENT", "ATTENDEE:mailto:staff@example.test\r\nEND:VEVENT")
  await assert.rejects(adapter.remove(key, event.id, changed.version), failed("conflict"))
  raw = prior.replace("X-LUMIERE:", "X-OTHER:")
  await assert.rejects(adapter.remove(key, event.id, changed.version), failed("conflict"))
  assert(!calls.some(call => call.method === "DELETE"))
  raw = prior
  await adapter.remove(key, event.id, changed.version)
  assert.equal(calls.at(-1)?.headers.get("if-match"), changed.version)
  assert.equal(await adapter.get(key, event.id), null)
})

test("CalDAV requests expanded events and rejects malformed or partially unavailable calendar reports", async () => {
  const xml = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
    <d:response><d:propstat><d:prop><c:calendar-data><![CDATA[BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART:20270304T120000Z
DTEND:20270304T123000Z
END:VEVENT
END:VCALENDAR]]></c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
  </d:multistatus>`
  const report = (body: string) => fixture(dav, () => new Response(body, { status: 207 }))
  const valid = report(xml)
  assert.deepEqual(await valid.adapter.busy(day), [slot])
  assert.equal(valid.calls[0].method, "REPORT")
  assert.match(valid.calls[0].body, /expand start="20270304T000000Z" end="20270305T000000Z"/)
  const allDay = xml.replace("DTSTART:20270304T120000Z\nDTEND:20270304T123000Z", "DTSTART;VALUE=DATE:20270304")
  assert.deepEqual(await report(allDay).adapter.busy(day), [{ start: day.start, stop: "2027-03-04T22:00:00.000Z" }])
  for (const invalid of ["<other/>", xml.replace("200 OK", "403 Forbidden"), "<!DOCTYPE a>" + xml, xml.replace("BEGIN:VEVENT", "BEGIN:VEVENT\nRRULE:FREQ=DAILY")]) {
    await assert.rejects(report(invalid).adapter.busy(day), failed("unavailable"))
  }
})

test("Google conditional delete fails on a remote change between verify and delete", async () => {
  let record: Record<string, unknown> = {}
  const { adapter, calls } = fixture({ provider: "google", ...oauth }, (_url, init) => {
    if (init.method === "POST") {
      record = { ...JSON.parse(String(init.body)), etag: '"verified"', status: "confirmed" }
    }
    if (init.method === "DELETE") return new Response("sensitive provider details", { status: 412 })
    return Response.json(record)
  })
  const event = await adapter.create(key, slot)
  await assert.rejects(adapter.remove(key, event.id, event.version), failed("conflict"))
  assert.equal(calls.at(-1)?.headers.get("if-match"), '"verified"')
  assert.equal(calls.filter(call => call.method === "DELETE").length, 1)
})

test("URL limits, redirects, provider errors, invalid intervals and response size fail closed", async () => {
  for (const calendarUrl of ["http://caldav.icloud.com/1/calendars/home/", "https://example.test/1/calendars/home/",
    "https://caldav.icloud.com@evil.test/1/calendars/home/", dav.calendarUrl + "?redirect=yes"]) {
    assert.throws(() => calendarProvider({ ...dav, calendarUrl }), failed("invalid"))
  }
  const cloud = fixture(dav, () => new Response(null, { status: 302, headers: { location: "https://example.test/" } }))
  await assert.rejects(cloud.adapter.busy({ start: day.start, stop: "2028-04-04T00:00:00Z" }), failed("invalid"))
  await assert.rejects(cloud.adapter.get(key, "../other.ics"), failed("conflict"))
  assert.equal(cloud.calls.length, 0)
  await assert.rejects(cloud.adapter.busy(day), failed("unavailable"))
  assert.equal(cloud.calls.length, 1)
  await assert.rejects(fixture(dav, () => { throw new Error("sensitive provider data") }).adapter.busy(day), failed("unavailable"))
  await assert.rejects(fixture(dav, () => new Response("x".repeat(1024 * 1024 + 1), { status: 207 })).adapter.busy(day), failed("unavailable"))
})
