import type { NextRequest } from "next/server"

import { proxyCompanySkill } from "../_company-skill"

export function POST(request: NextRequest) {
  return proxyCompanySkill(request, "insights-scan", (body) => ({
    maxInsights: body.maxInsights ?? body.max_insights ?? null,
    abnormalAmountThreshold: body.abnormalAmountThreshold ?? body.abnormal_amount_threshold ?? null,
  }))
}
