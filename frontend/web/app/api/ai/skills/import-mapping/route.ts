import { type NextRequest, NextResponse } from "next/server"

import { proxyCompanySkill } from "../_company-skill"

export function POST(request: NextRequest) {
  return proxyCompanySkill(request, "import-mapping", (body) => {
    const targetEntity =
      typeof body.targetEntity === "string"
        ? body.targetEntity.trim()
        : typeof body.target_entity === "string"
          ? body.target_entity.trim()
          : ""
    if (!targetEntity) {
      return NextResponse.json({ error: "targetEntity is required" }, { status: 400 })
    }
    return {
      targetEntity,
      csvText: body.csvText ?? body.csv_text ?? null,
      csvDelimiter: body.csvDelimiter ?? body.csv_delimiter ?? null,
      headers: body.headers ?? null,
      sampleRows: body.sampleRows ?? body.sample_rows ?? null,
      mapping: body.mapping ?? null,
      priorMappings: body.priorMappings ?? body.prior_mappings ?? null,
      bundleKey: body.bundleKey ?? body.bundle_key ?? null,
      maxRows: body.maxRows ?? body.max_rows ?? null,
    }
  })
}
