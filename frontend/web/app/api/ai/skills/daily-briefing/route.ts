import type { NextRequest } from "next/server"

import { proxyCompanySkill } from "../_company-skill"

export function POST(request: NextRequest) {
  return proxyCompanySkill(request, "daily-briefing", (body) => ({
    sinceMicros: body.sinceMicros ?? body.since_micros ?? null,
    untilMicros: body.untilMicros ?? body.until_micros ?? null,
    allowedModules: body.allowedModules ?? body.allowed_modules ?? [],
    activityQuery: body.activityQuery ?? body.activity_query ?? null,
    topK: body.topK ?? body.top_k ?? null,
  }))
}
