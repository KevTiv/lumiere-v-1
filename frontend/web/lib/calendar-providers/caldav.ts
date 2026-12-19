import { SaxesParser } from "saxes"
import { parseZonedCalendarInput, validCalendarTimezone, zonedCalendarDayStart } from "@lumiere/erp-shared/calendar-timezone"
import { rangeUtc, readBody, request, requireProvider, versionTag } from "./shared"
import type { BusyRange, CalendarAdapter, CalendarCredentials } from "./shared"

const calNamespace = "urn:ietf:params:xml:ns:caldav"
const stamp = (value: string) => value.slice(0, 19).replace(/[-:]/g, "") + "Z"

function calendarRoot(input: string) {
  requireProvider(typeof input === "string" && URL.canParse(input), "invalid")
  const url = new URL(input)
  // Resolve the collection at provisioning time. No discovery, redirects, or server-supplied hrefs.
  requireProvider(url.protocol === "https:" && /^(?:p\d{1,3}-)?caldav\.icloud\.com$/.test(url.hostname)
    && !url.port && !url.username && !url.password && !url.search && !url.hash &&
    /^\/\d+\/calendars\/[a-zA-Z0-9._~-]+\/?$/.test(url.pathname), "invalid")
  return url.origin + url.pathname.replace(/\/?$/, "/")
}

// Fail on partial multistatus responses. A bad item must never be treated as free availability.
function calendarData(xml: string) {
  const parser = new SaxesParser({ xmlns: true })
  const results: string[] = []
  let depth = 0
  let responses = 0
  let statuses = 0
  let capture = ""
  let text = ""
  parser.on("doctype", () => { throw new Error("Unsupported document type") })
  parser.on("opentag", tag => {
    depth++
    requireProvider(depth <= 12 && !capture)
    if (depth === 1) requireProvider(tag.uri === "DAV:" && tag.local === "multistatus")
    if (depth === 2) {
      requireProvider(tag.uri === "DAV:" && tag.local === "response")
      responses++
    }
    if ((tag.uri === "DAV:" && tag.local === "status") || (tag.uri === calNamespace && tag.local === "calendar-data")) {
      capture = tag.local
      text = ""
    }
  })
  parser.on("text", value => { if (capture) text += value })
  parser.on("cdata", value => { if (capture) text += value })
  parser.on("closetag", () => {
    if (capture === "status") {
      requireProvider(/^HTTP\/\S+ 200\b/.test(text.trim()))
      statuses++
    } else if (capture === "calendar-data") results.push(text)
    capture = ""
    if (depth === 2) requireProvider(responses === results.length && statuses >= responses)
    depth--
  })
  parser.write(xml).close()
  return results
}

type Component = Map<string, { value: string; params: string[] }>
function events(text: string) {
  const components: Component[] = []
  const stack: string[] = []
  for (const line of text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n")) {
    if (!line) continue
    const index = line.indexOf(":")
    requireProvider(index > 0)
    const [field, ...params] = line.slice(0, index).split(";")
    const key = field.toUpperCase()
    const value = line.slice(index + 1)
    if (key === "BEGIN") {
      if (value === "VEVENT") {
        requireProvider(stack.length === 1 && stack[0] === "VCALENDAR")
        components.push(new Map())
      }
      stack.push(value)
    } else if (key === "END") {
      requireProvider(stack.pop() === value)
    } else if (stack.at(-1) === "VEVENT") {
      const current = components.at(-1)!
      requireProvider(!current.has(key) || !["UID", "X-LUMIERE", "CLASS", "DTSTART", "DTEND", "STATUS", "TRANSP"].includes(key))
      current.set(key, { value, params })
    }
  }
  requireProvider(!stack.length && components.length > 0)
  return components
}

function eventRange(event: Component, defaultZone?: string) {
  function date(field: string) {
    let part = event.get(field)
    // A date-only event without an explicit end lasts one calendar day, including on DST changes.
    const first = event.get("DTSTART")
    if (!part && field === "DTEND" && first && /^\d{8}$/.test(first.value) && !event.has("DURATION")) {
      const { value } = first
      const next = new Date(0)
      next.setUTCFullYear(+value.slice(0, 4), +value.slice(4, 6) - 1, +value.slice(6) + 1)
      part = { value: next.toISOString().slice(0, 10).replaceAll("-", ""), params: first.params }
    }
    requireProvider(part)
    const match = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(part.value)
    requireProvider(match)
    const [, year, month, day, hour, minute, second, utc] = match
    const zone = utc ? "UTC" : part.params.find(p => p.startsWith("TZID="))?.slice(5).replace(/^"|"$/g, "") ?? defaultZone
    requireProvider(zone && validCalendarTimezone(zone))
    const localDate = year + "-" + month + "-" + day
    const result = hour ? parseZonedCalendarInput(localDate + "T" + hour + ":" + minute + ":" + second, zone)
      : zonedCalendarDayStart(localDate, zone)
    requireProvider(result)
    return result.toISOString()
  }
  requireProvider(!event.has("RRULE") && !event.has("RDATE") && !event.has("EXDATE"))
  return { start: date("DTSTART"), stop: date("DTEND") }
}

function newBlock(tag: string, range: BusyRange) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lumiere//Activity calendar//EN",
    "BEGIN:VEVENT", "UID:" + tag, "X-LUMIERE:" + tag,
    "DTSTAMP:" + stamp(new Date().toISOString()), "DTSTART:" + stamp(range.start), "DTEND:" + stamp(range.stop),
    "SUMMARY:Work review", "TRANSP:OPAQUE", "CLASS:PRIVATE", "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n")
}

export function caldav(config: Extract<CalendarCredentials, { provider: "icloud" }>, transport: typeof fetch): CalendarAdapter {
  const root = calendarRoot(config.calendarUrl)
  requireProvider(config.username && !config.username.includes(":") && config.appPassword, "invalid")
  const auth = "Basic " + Buffer.from(config.username + ":" + config.appPassword).toString("base64")

  function send(path: string, method: string, headers: Record<string, string>, body?: string, allowed?: number[]) {
    return request(transport, root + path, { method, headers: { Authorization: auth, ...headers }, body }, allowed)
  }
  const resource = (tag: string, remoteId: string) => {
    requireProvider(remoteId === tag + ".ics", "conflict")
    return remoteId
  }

  async function read(tag: string, id: string) {
    const result = await send(resource(tag, id), "GET", { Accept: "text/calendar" }, undefined, [404, 410])
    if (!result.ok) return null
    const raw = await readBody(result, 128 * 1024)
    const blocks = events(raw)
    const event = blocks[0]
    requireProvider(blocks.length === 1 && event.get("UID")?.value === tag && event.get("X-LUMIERE")?.value === tag
      && event.get("CLASS")?.value === "PRIVATE" && event.get("STATUS")?.value !== "CANCELLED"
      && !event.has("ATTENDEE") && !event.has("ORGANIZER") && !event.has("RECURRENCE-ID")
      && !event.has("RRULE") && !event.has("RDATE") && !event.has("EXDATE")
      && event.get("DTSTART")?.value.includes("T") && event.get("DTEND")?.value.includes("T"), "conflict")
    const version = versionTag(result.headers.get("etag"))
    requireProvider(!version.startsWith("W/"))
    const range = rangeUtc(eventRange(event, config.timeZone))
    return { raw, block: { ...range, id, version } }
  }

  async function afterWrite(tag: string, id: string) {
    const result = await read(tag, id)
    requireProvider(result)
    return result.block
  }
  const content = { "Content-Type": "text/calendar; charset=utf-8" }
  return {
    async busy(range) {
      const bounds = `start="${stamp(range.start)}" end="${stamp(range.stop)}"`
      const xml = `<C:calendar-query xmlns:D="DAV:" xmlns:C="${calNamespace}">
<D:prop><C:calendar-data><C:expand ${bounds}/></C:calendar-data></D:prop>
<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range ${bounds}/></C:comp-filter></C:comp-filter></C:filter>
</C:calendar-query>`
      const response = await send("", "REPORT", { Depth: "1", "Content-Type": "application/xml; charset=utf-8" }, xml)
      requireProvider(response.status === 207)
      const ranges: BusyRange[] = []
      for (const raw of calendarData(await readBody(response))) {
        for (const event of events(raw)) {
          if (event.get("STATUS")?.value === "CANCELLED" || event.get("TRANSP")?.value === "TRANSPARENT") continue
          ranges.push(eventRange(event, config.timeZone))
        }
      }
      return ranges
    },
    async create(tag, range) {
      const id = tag + ".ics"
      const response = await send(id, "PUT", { ...content, "If-None-Match": "*" }, newBlock(tag, range), [412])
      await response.body?.cancel()
      return afterWrite(tag, id)
    },
    async get(tag, id) { return (await read(tag, id))?.block ?? null },
    async move(tag, id, version, range) {
      // Preserve provider fields and any user annotations when replacing the whole file.
      const current = await read(tag, id)
      requireProvider(current && current.block.version === version, "conflict")
      const values = { DTSTART: stamp(range.start), DTEND: stamp(range.stop), DTSTAMP: stamp(new Date().toISOString()) }
      const lines = current.raw.replace(/\r\n?/g, "\n").split("\n")
      const changed = new Set<string>()
      const updated = lines.map((line, index) => {
        const match = /^(DTSTART|DTEND|DTSTAMP)(?:;[^:]*)?:/.exec(line)
        if (!match) return line
        const field = match[1] as keyof typeof values
        requireProvider(!changed.has(field) && !/^[ \t]/.test(lines[index + 1] ?? ""), "conflict")
        changed.add(field)
        return field + ":" + values[field]
      }).join("\r\n")
      requireProvider(changed.size === 3, "conflict")
      const response = await send(id, "PUT", { ...content, "If-Match": version }, updated)
      await response.body?.cancel()
      return afterWrite(tag, id)
    },
    async remove(tag, id, version) {
      const response = await send(resource(tag, id), "DELETE", { "If-Match": version })
      await response.body?.cancel()
    },
  }
}
