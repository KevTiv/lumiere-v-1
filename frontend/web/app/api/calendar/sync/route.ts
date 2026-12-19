import { resolveRequestCredentials } from "@/lib/auth-credentials"
import { sameOriginWorkRequest, readWorkCommand } from "@/lib/work-bridge-request"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { CalendarBridgeError, syncCalendar } from "@/lib/calendar-bridge"
import { CalendarProviderError, calendarProvider } from "@/lib/calendar-providers"

export const runtime = "nodejs"

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } })
}

export async function POST(request: Request) {
  try {
    if (!sameOriginWorkRequest(request)) return json({ error: "denied" }, 403)
    const { authorization } = await resolveRequestCredentials(request)
    if (!authorization) return json({ error: "denied" }, 401)
    const payload = await readWorkCommand(request, 8192)
    const base = resolveApiServerBaseUrl()
    const secret = process.env.LUMIERE_WORK_BRIDGE_SECRET
    const result = await syncCalendar(payload, process.env.LUMIERE_CALENDAR_CONNECTIONS, async body => {
      if (!base || !secret || Buffer.byteLength(secret) < 32) throw new CalendarBridgeError("unavailable")
      const response = await fetch(base + "/v1/calendar/bridge", {
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { Authorization: authorization, "Content-Type": "application/json", "x-lumiere-work-bridge": secret },
        body: JSON.stringify(body),
      })
      if (response.status === 401 || response.status === 403) throw new CalendarBridgeError("denied")
      if (response.status === 409) throw new CalendarBridgeError("conflict")
      if (!response.ok) throw new CalendarBridgeError("unavailable")
      return response.json()
    }, calendarProvider)
    return json(result)
  } catch (error) {
    // Do not return or log upstream URLs, response bodies, or configuration errors.
    const code = error instanceof CalendarBridgeError || error instanceof CalendarProviderError ? error.code : "unavailable"
    return json({ error: code }, code === "invalid" ? 400 : code === "denied" ? 403 : code === "conflict" ? 409 : 503)
  }
}
