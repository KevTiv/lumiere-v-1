import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

import { positiveInteger } from "../_lib/positive-integer"
import { DEFAULT_AI_PRIVACY_POLICY, resolveAiPrivacyPolicy } from "../_lib/ai-privacy-policy"

function load(file: string, dependencies: Record<string, unknown>) {
  const script = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  runInNewContext(script.outputText, {
    exports, Response, Error,
    require(id: string) {
      assert.ok(id in dependencies, "unexpected dependency " + id)
      return dependencies[id]
    },
  })
  return exports
}

function fixture(skill: string) {
  const calls: { path: string; body: Record<string, unknown> }[] = []
  const settings = { configured: true, authenticated: true, invalidPolicy: false, status: 201, text: '{"ok":true}', fail: false }
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: Response },
    "./positive-integer": { positiveInteger },
    "@/lib/ai-gateway-server": {
      resolveAiGatewayBaseUrl: () => settings.configured ? "https://gateway.invalid" : null,
      fetchAiGateway: async (path: string, request: RequestInit) => {
        if (settings.fail) throw new Error("offline")
        calls.push({ path, body: JSON.parse(String(request.body)) })
        return { status: settings.status, text: settings.text }
      },
    },
    "@/lib/api-session": {
      resolveApiSession: async () => settings.authenticated
        ? {
            organizationId: 7,
            stdbToken: "trusted",
            identityHex: "abc",
            fieldAccess: settings.invalidPolicy ? {} : undefined,
          }
        : null,
    },
    "@/lib/company-scope-server": {
      companyIdBelongsToOrganization: async (_session: unknown, id: number) => id === 8,
    },
  }
  dependencies["../_lib/route-helpers"] = load("../_lib/route-helpers.ts", dependencies)
  dependencies["../_lib/ai-privacy-policy"] = { resolveAiPrivacyPolicy }
  dependencies["../_company-skill"] = load("./_company-skill.ts", dependencies)
  const route = load("./" + skill + "/route.ts", dependencies) as { POST(request: Request): Promise<Response> }
  const post = (body: unknown) => route.POST(new Request("https://web.invalid", {
    method: "POST", body: JSON.stringify(body),
  }))
  return { calls, post, settings }
}

for (const [skill, input, fields] of [
  ["daily-briefing", { top_k: 0 }, { topK: 0, allowedModules: [], activityQuery: null, sinceMicros: null, untilMicros: null }],
  ["insights-scan", { max_insights: 4 }, { maxInsights: 4, abnormalAmountThreshold: null }],
  ["import-mapping", { target_entity: " product ", sample_rows: [["A"]] }, {
    targetEntity: "product", sampleRows: [["A"]], csvText: null, csvDelimiter: null, headers: null,
    priorMappings: null, bundleKey: null, maxRows: null, mapping: null,
  }],
] as const) {
  test(skill + " validates scope first and forwards only trusted context and skill inputs", async () => {
    const { calls, post, settings } = fixture(skill)
    settings.configured = false
    assert.equal((await post(null)).status, 503)
    settings.configured = true
    settings.authenticated = false
    assert.equal((await post(null)).status, 401)
    settings.authenticated = true
    assert.equal((await post(null)).status, 400)
    assert.equal((await post({ companyId: "8x" })).status, 400)
    assert.equal((await post({ companyId: 9 })).status, 403)
    if (skill === "import-mapping") assert.equal((await post({ companyId: 8 })).status, 400)
    assert.equal(calls.length, 0)
    const body = { ...input, company_id: "8", orgId: 99, stdbToken: "invalid", unrelated: true }
    const response = await post(body)
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), { ok: true })
    assert.deepEqual(calls, [{
      path: "/v1/skills/" + skill,
      body: { ...fields, companyId: 8, orgId: 7, stdbToken: "trusted", identityHex: "abc", orgPrivacyPolicy: DEFAULT_AI_PRIVACY_POLICY },
    }])
    settings.status = 429
    settings.text = "try later"
    const malformed = await post(body)
    assert.equal(malformed.status, 429)
    assert.deepEqual(await malformed.json(), { error: "try later" })
    settings.text = ""
    assert.deepEqual(await (await post(body)).json(), {})
    settings.invalidPolicy = true
    assert.equal((await post(body)).status, 502)
    assert.equal(calls.length, 3)
    settings.invalidPolicy = false
    settings.fail = true
    assert.equal((await post(body)).status, 502)
  })
}
