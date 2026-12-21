import { z } from "zod"
import { rangeUtc, readBody, request, requireProvider, versionTag } from "./shared"
import type { BusyRange, CalendarAdapter, CalendarCredentials } from "./shared"

const graphRoot = "https://graph.microsoft.com/v1.0/me"
const googleRoot = "https://www.googleapis.com/calendar/v3"
const propertyId = "String {256c46e1-b505-4a46-86c7-015c28d3d5ca} Name LumiereManagedBlock"
const googleDate = z.object({ dateTime: z.string().datetime({ offset: true }) })
const graphDate = z.object({ dateTime: z.string(), timeZone: z.string() })
const graphTimes = z.object({ start: graphDate, end: graphDate })
const graphPage = z.object({
  value: z.array(graphTimes.extend({ isCancelled: z.boolean(), showAs: z.string() })),
  "@odata.nextLink": z.string().optional(),
})
const googleSchedule = z.object({
  calendars: z.record(z.object({
    errors: z.array(z.unknown()).optional(),
    busy: z.array(z.object({ start: z.string().datetime({ offset: true }), end: z.string().datetime({ offset: true }) })),
  })),
})

function graphUtc(field: z.infer<typeof graphDate>) {
  requireProvider(field.timeZone === "UTC" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z?$/.test(field.dateTime))
  return new Date(field.dateTime.replace(/Z?$/, "Z")).toISOString()
}

function times(range: BusyRange, google: boolean) {
  const instant = (date: string) => google ? { dateTime: date } : { dateTime: date.slice(0, -1), timeZone: "UTC" }
  return { start: instant(range.start), end: instant(range.stop) }
}

function eventId(value: unknown): string {
  requireProvider(typeof value === "string" && /^[a-zA-Z0-9_+=\/-]{1,2048}$/.test(value), "invalid")
  return value
}

const asJson = async (response: Response): Promise<unknown> => JSON.parse(await readBody(response))

export function cloudCalendar(config: Exclude<CalendarCredentials, { provider: "icloud" }>, transport: typeof fetch): CalendarAdapter {
  const google = config.provider === "google"
  const id = config.calendarId ?? "primary"
  requireProvider(id && id !== "." && id !== ".." && id.length < 1024, "invalid")
  const calendar = encodeURIComponent(id)
  const root = google ? `${googleRoot}/calendars/${calendar}`
    : id === "primary" ? graphRoot : `${graphRoot}/calendars/${calendar}`
  const events = root + "/events"
  const tenant = config.tenantId ?? "common"
  requireProvider(/^[a-zA-Z0-9-]+$/.test(tenant) && config.clientId && config.clientSecret && config.refreshToken, "invalid")
  let token: string | undefined
  let expiresAt = 0

  async function send(url: string, method = "GET", data?: object, match?: string, allowed: number[] = []) {
    if (!token || Date.now() >= expiresAt) {
      const endpoint = google ? "https://oauth2.googleapis.com/token"
        : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`
      const response = await request(transport, endpoint, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token", client_id: config.clientId,
          client_secret: config.clientSecret, refresh_token: config.refreshToken,
        }),
      }, [400])
      requireProvider(response.ok, "unauthorized")
      const grant = z.object({ access_token: z.string().min(1), expires_in: z.number().optional() }).parse(await asJson(response))
      token = grant.access_token
      expiresAt = Date.now() + Math.max(0, (grant.expires_in ?? 300) - 60) * 1000
    }
    return request(transport, url, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(data && { "Content-Type": "application/json" }),
        ...(!google && { Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"' }),
        ...(match && { "If-Match": match }),
      },
      body: data && JSON.stringify(data),
    }, allowed)
  }

  async function busy(window: BusyRange) {
    if (google) {
      const response = await send(googleRoot + "/freeBusy", "POST", {
        timeMin: window.start, timeMax: window.stop, items: [{ id }],
      })
      const schedule = googleSchedule.parse(await asJson(response)).calendars[id]
      requireProvider(schedule && !schedule.errors?.length && Array.isArray(schedule.busy))
      return schedule.busy.map(({ start, end }) => ({ start, stop: end }))
    }
    // Calendar view also works with Microsoft personal and secondary calendars.
    const view = root + "/calendarView"
    let next = view + "?" + new URLSearchParams({
      startDateTime: window.start, endDateTime: window.stop, "$select": "start,end,showAs,isCancelled", "$top": "200",
    })
    const ranges: BusyRange[] = []
    for (let page = 0; page < 20; page++) {
      const data = graphPage.parse(await asJson(await send(next)))
      for (const event of data.value) {
        if (!event.isCancelled && event.showAs !== "free") {
          ranges.push({ start: graphUtc(event.start), stop: graphUtc(event.end) })
        }
      }
      if (!data["@odata.nextLink"]) return ranges
      // Only accept a continuation for the exact resource, never an arbitrary provider-supplied URL.
      const link = new URL(data["@odata.nextLink"])
      requireProvider(!link.username && !link.password && !link.hash && link.origin + link.pathname === view && link.search)
      next = view + link.search
    }
    throw new Error("Too many calendar pages")
  }

  async function get(tag: string, remoteId: string) {
    const target = events + "/" + encodeURIComponent(eventId(remoteId))
    const query = google ? "" : "?" + new URLSearchParams({
      "$select": "id,start,end,attendees,isCancelled,isOrganizer,isAllDay,sensitivity,type,recurrence",
      "$expand": `singleValueExtendedProperties($filter=id eq '${propertyId}')`,
    })
    const response = await send(target + query, "GET", undefined, undefined, [404, 410])
    if (!response.ok) return null
    const raw = await asJson(response)
    if (google) {
      const event = z.object({
        id: z.string(), etag: z.string(), visibility: z.string().optional(), status: z.string(),
        attendees: z.array(z.unknown()).optional(), attendeesOmitted: z.boolean().optional(),
        recurrence: z.unknown(), recurringEventId: z.unknown(), extendedProperties: z.object({
          private: z.record(z.string()).optional(),
        }).optional(),
      }).parse(raw)
      requireProvider(event.id === remoteId && remoteId === tag && event.extendedProperties?.private?.lumiereBlock === tag &&
        event.visibility === "private" && event.status === "confirmed" && !event.attendeesOmitted &&
        !event.attendees?.length && !event.recurrence && !event.recurringEventId, "conflict")
      const dates = z.object({ start: googleDate, end: googleDate }).parse(raw)
      return {
        ...rangeUtc({ start: new Date(dates.start.dateTime).toISOString(), stop: new Date(dates.end.dateTime).toISOString() }),
        id: remoteId, version: versionTag(event.etag),
      }
    }
    const event = graphTimes.extend({
      id: z.string(), "@odata.etag": z.string(), isCancelled: z.boolean(), isOrganizer: z.boolean(),
      attendees: z.array(z.unknown()), type: z.string(), sensitivity: z.string(), recurrence: z.unknown(), isAllDay: z.boolean(),
      singleValueExtendedProperties: z.array(z.object({ id: z.string(), value: z.string() })).optional(),
    }).parse(raw)
    requireProvider(event.id === remoteId && event.singleValueExtendedProperties?.some(p => p.id === propertyId && p.value === tag)
      && event.isOrganizer && !event.isCancelled && !event.isAllDay && event.sensitivity === "private" && !event.attendees.length
      && event.type === "singleInstance" && !event.recurrence, "conflict")
    return {
      ...rangeUtc({ start: graphUtc(event.start), stop: graphUtc(event.end) }),
      id: remoteId, version: versionTag(event["@odata.etag"]),
    }
  }

  async function afterWrite(tag: string, remoteId: string) {
    const event = await get(tag, remoteId)
    requireProvider(event)
    return event
  }

  async function create(tag: string, range: BusyRange) {
    if (google) {
      // Google restricts caller-assigned IDs to base32hex. A lowercase SHA-256 digest satisfies that alphabet.
      const response = await send(events + "?sendUpdates=none", "POST", {
        id: tag, summary: "Work review", visibility: "private", transparency: "opaque", ...times(range, true),
        extendedProperties: { private: { lumiereBlock: tag } }, reminders: { useDefault: false },
      }, undefined, [409])
      await response.body?.cancel()
      return afterWrite(tag, tag)
    }
    // Graph's transactionId deduplicates immediate retries. The extension also survives a lost create response.
    const lookup = new URLSearchParams({
      "$filter": `singleValueExtendedProperties/any(p:p/id eq '${propertyId}' and p/value eq '${tag}')`,
      "$select": "id", "$top": "2",
    })
    const found = z.object({ value: z.array(z.object({ id: z.string() })), "@odata.nextLink": z.string().optional() })
      .parse(await asJson(await send(events + "?" + lookup)))
    requireProvider(!found["@odata.nextLink"] && found.value.length <= 1, "conflict")
    if (found.value.length) return afterWrite(tag, found.value[0].id)
    const result = await send(events, "POST", {
      subject: "Work review", ...times(range, false), sensitivity: "private", showAs: "busy", isReminderOn: false,
      transactionId: tag, singleValueExtendedProperties: [{ id: propertyId, value: tag }],
    })
    const created = z.object({ id: z.string() }).parse(await asJson(result))
    return afterWrite(tag, created.id)
  }

  const writeTarget = (id: string) => events + "/" + encodeURIComponent(eventId(id)) + (google ? "?sendUpdates=none" : "")
  return {
    busy, create, get,
    async move(tag, remoteId, version, range) {
      const response = await send(writeTarget(remoteId), "PATCH", times(range, google), version)
      await response.body?.cancel()
      return afterWrite(tag, remoteId)
    },
    async remove(_tag, remoteId, version) {
      const response = await send(writeTarget(remoteId), "DELETE", undefined, version)
      await response.body?.cancel()
    },
  }
}
