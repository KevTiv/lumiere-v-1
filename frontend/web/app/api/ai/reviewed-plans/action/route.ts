import { type NextRequest, NextResponse } from "next/server"

import { fetchAiGateway } from "@/lib/ai-gateway-server"
import {
  parseJsonBody,
  positiveInteger,
  requireAiRouteContext,
  validateCompanyScope,
} from "../../_lib/route-helpers"

const NO_STORE = { "Cache-Control": "no-store" }

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store")
  return response
}

function parseGatewayJson(text: string): unknown {
  if (!text) return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { error: text }
  }
}

/**
 * POST /api/ai/reviewed-plans/action
 * Session-owned BFF proxy executing a typed reviewed-plan lifecycle action
 * (view, resume, select_choice, approve_step, execute_step, reconcile_step, pause, cancel).
 */
export async function POST(request: NextRequest) {
  const context = await requireAiRouteContext(request)
  if (!context.ok) return withNoStore(context.response)

  const { session, orgId } = context.context
  if (!session.identityHex || session.identityHex === "unknown" || !session.stdbToken.trim()) {
    return NextResponse.json(
      { error: "Authenticated actor context required" },
      { status: 403, headers: NO_STORE },
    )
  }
  if (!process.env.LUMIERE_AI_GATEWAY_INTERNAL_SECRET?.trim()) {
    return NextResponse.json(
      { error: "Reviewed plan service unavailable" },
      { status: 503, headers: NO_STORE },
    )
  }

  const parsed = await parseJsonBody(request)
  if (!parsed.ok) return withNoStore(parsed.response)

  const companyId = positiveInteger(parsed.body.companyId)
  const companyError = await validateCompanyScope(session, companyId)
  if (companyError) return withNoStore(companyError)

  const planId = typeof parsed.body.planId === "string" ? parsed.body.planId.trim() : ""
  if (!planId) {
    return NextResponse.json(
      { error: "planId is required" },
      { status: 400, headers: NO_STORE },
    )
  }

  const action = parsed.body.action
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return NextResponse.json(
      { error: "action object is required" },
      { status: 400, headers: NO_STORE },
    )
  }

  try {
    const gw = await fetchAiGateway("/v1/internal/harness/reviewed-plans/action", {
      method: "POST",
      headers: {
        "x-lumiere-organization-id": String(orgId),
        "x-lumiere-company-id": String(companyId),
        "x-lumiere-actor-identity": session.identityHex,
        "x-lumiere-actor-token": session.stdbToken,
      },
      body: JSON.stringify({
        companyId,
        planId,
        action,
      }),
      signal: request.signal,
    })
    return NextResponse.json(parseGatewayJson(gw.text), {
      status: gw.status,
      headers: NO_STORE,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return NextResponse.json(
      { error: "Reviewed plan action request failed", detail },
      { status: 502, headers: NO_STORE },
    )
  }
}
