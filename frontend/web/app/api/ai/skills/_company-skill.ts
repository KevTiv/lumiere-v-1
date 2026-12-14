import { type NextRequest, NextResponse } from "next/server"

import { resolveAiGatewayBaseUrl } from "@/lib/ai-gateway-server"
import { resolveAiPrivacyPolicy } from "../_lib/ai-privacy-policy"
import {
  type JsonObject,
  parseJsonBody,
  positiveInteger,
  proxyAiGateway,
  requireAiRouteContext,
  validateCompanyScope,
} from "../_lib/route-helpers"

type CompanySkill = "daily-briefing" | "insights-scan" | "import-mapping"

/** Scope checks precede skill-specific validation. Only selected fields cross the gateway. */
export async function proxyCompanySkill(
  request: NextRequest,
  skill: CompanySkill,
  selectFields: (body: JsonObject) => JsonObject | NextResponse,
) {
  const context = await requireAiRouteContext(request)
  if (!context.ok) return context.response

  const parsed = await parseJsonBody(request)
  if (!parsed.ok) return parsed.response

  const { session, orgId } = context.context
  const { body } = parsed
  const companyId = positiveInteger(body.companyId ?? body.company_id)
  const companyError = await validateCompanyScope(session, companyId)
  if (companyError) return companyError

  const fields = selectFields(body)
  if (fields instanceof NextResponse) return fields
  if (!resolveAiGatewayBaseUrl()) {
    return NextResponse.json({ error: "AI gateway is not configured" }, { status: 503 })
  }

  return proxyAiGateway("/v1/skills/" + skill, () => ({
    orgId,
    companyId,
    ...fields,
    stdbToken: session.stdbToken,
    identityHex: session.identityHex,
    orgPrivacyPolicy: resolveAiPrivacyPolicy(session.fieldAccess),
  }))
}
