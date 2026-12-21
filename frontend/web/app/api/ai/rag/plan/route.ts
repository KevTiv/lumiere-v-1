import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { fetchAiGateway } from "@/lib/ai-gateway-server"
import { chatReadPlan } from "@/lib/assistant-read-plan"
import { canReadAssistantSurface } from "@/lib/assistant-draft-permissions"
import { plannerScope } from "@/lib/chat-planner-scope"
import { sessionPermissionCheck } from "@/lib/session-permissions"
import { chatLocale, parseRagRequest } from "../../_lib/rag-request"
import { requireAiRouteContext, validateCompanyScope } from "../../_lib/route-helpers"

const id = z.number().int().positive().safe()
const input = z
  .object({
    query: z.string().trim().min(1).max(512),
    module: z.string().max(128).optional(),
    locale: chatLocale,
    companyId: id,
    agentId: id.optional(),
  })
  .strict()

export async function POST(request: NextRequest) {
  const context = await requireAiRouteContext(request)
  if (!context.ok) return context.response
  const parsed = await parseRagRequest(request)
  if (!parsed.ok) return parsed.response
  const payload = input.safeParse(parsed.body)
  if (!payload.success) return NextResponse.json({ error: "Invalid question" }, { status: 400 })
  const { session, orgId } = context.context
  const { query, locale, module, companyId, agentId } = payload.data
  const denied = await validateCompanyScope(session, companyId)
  if (denied) return denied
  if (
    !plannerScope(orgId).companyIds.includes(companyId) ||
    !session.identityHex ||
    session.identityHex === "unknown" ||
    !session.stdbToken.trim()
  ) {
    return NextResponse.json({ error: "Planner unavailable" }, { status: 403 })
  }
  const allows = sessionPermissionCheck(session)
  const canRun = allows("ai_agent_run", "write") && canReadAssistantSurface("accounting", allows)
  try {
    const response = await fetchAiGateway("/v1/harness/read-plan", {
      method: "POST",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      headers: {
        "x-lumiere-organization-id": String(orgId),
        "x-lumiere-company-id": String(companyId),
        "x-lumiere-actor-identity": session.identityHex,
        "x-lumiere-actor-token": session.stdbToken,
      },
      body: JSON.stringify({
        query,
        locale,
        module,
        agent_id: agentId,
        ui_action_offers: canRun ? ["start_skill_run"] : [],
      }),
    })
    if (response.ok) {
      const plan = chatReadPlan.parse(JSON.parse(response.text))
      if (plan.plan !== "handoff" || (canRun && (!agentId || agentId === plan.estimate.agent_id)))
        return NextResponse.json(plan)
    }
  } catch {
    // Keep internal errors and the original question out of the public response.
  }
  return NextResponse.json({ error: "Planner unavailable" }, { status: 503 })
}
