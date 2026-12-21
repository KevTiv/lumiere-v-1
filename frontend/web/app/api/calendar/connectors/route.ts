import { resolveRequestCredentials } from "@/lib/auth-credentials"
import { sameOriginWorkRequest, readWorkCommand } from "@/lib/work-bridge-request"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { CalendarConnectorError, connectorCommandSchema } from "./_connector-service"

export const runtime = "nodejs"

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } })
}

const ACTION_PATHS: Record<string, string> = {
  status: "/v1/calendar/connectors/status",
  oauth_start: "/v1/calendar/connectors/oauth/start",
  oauth_callback: "/v1/calendar/connectors/oauth/callback",
  icloud_connect: "/v1/calendar/connectors/icloud/connect",
  disconnect: "/v1/calendar/connectors/disconnect",
  resolve_conflict: "/v1/calendar/connectors/conflicts/resolve",
}

export async function POST(request: Request) {
  try {
    if (!sameOriginWorkRequest(request)) return json({ error: "denied" }, 403)
    const { authorization } = await resolveRequestCredentials(request)
    if (!authorization) return json({ error: "denied" }, 401)
    const raw = await readWorkCommand(request, 8192)
    const parsed = connectorCommandSchema.safeParse(raw)
    if (!parsed.success) return json({ error: "invalid" }, 400)

    const base = resolveApiServerBaseUrl()
    const secret = process.env.LUMIERE_WORK_BRIDGE_SECRET
    if (!base || !secret || Buffer.byteLength(secret) < 32) {
      return json({ error: "unavailable" }, 503)
    }

    const command = parsed.data
    const path = ACTION_PATHS[command.action]
    if (!path) return json({ error: "invalid" }, 400)
    const { action: _action, ...upstreamBody } = command

    const response = await fetch(base + path, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
        "x-lumiere-work-bridge": secret,
      },
      body: JSON.stringify(upstreamBody),
    })

    if (response.status === 401 || response.status === 403) return json({ error: "denied" }, 403)
    if (response.status === 404) return json({ error: "not_found" }, 404)
    if (response.status === 409) return json({ error: "conflict" }, 409)
    if (response.status === 400) return json({ error: "invalid" }, 400)
    if (!response.ok) return json({ error: "unavailable" }, 503)
    return json(await response.json())
  } catch (error) {
    const code = error instanceof CalendarConnectorError ? error.code : "unavailable"
    const status = code === "invalid" ? 400 : code === "denied" ? 403 : code === "conflict" ? 409 : code === "not_found" ? 404 : 503
    return json({ error: code }, status)
  }
}
