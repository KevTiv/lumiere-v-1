import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync(new URL('./route.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const workbookId = 'c'.repeat(32)
const actor = 'd'.repeat(64)

function fixture(options: { companyDenied?: boolean; missingSecret?: boolean; upstreamStatus?: number } = {}) {
  const calls: { path: string; init: RequestInit }[] = []
  const dependencies: Record<string, unknown> = {
    'next/server': { NextResponse: Response },
    '../../_lib/route-helpers': {
      requireAiRouteContext: async () => ({ ok: true, context: { orgId: 7, session: { identityHex: actor, stdbToken: 'session' } } }),
      parseJsonBody: async (request: Request) => ({ ok: true, body: await request.json() }),
      validateCompanyScope: async (_: unknown, companyId: number) => {
        assert.equal(companyId, 42)
        return options.companyDenied ? Response.json({ error: 'Forbidden' }, { status: 403 }) : null
      },
    },
    '@/lib/ai-gateway-server': { fetchAiGatewayResponse: async (path: string, init: RequestInit) => {
      calls.push({ path, init })
      return Response.json(options.upstreamStatus ? { error: 'private upstream detail' } : { status: 'prepared', workbookId },
        { status: options.upstreamStatus ?? 200 })
    } },
  }
  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } }
  runInNewContext(compiled, { module, exports: module.exports, Response,
    process: { env: { LUMIERE_AI_GATEWAY_INTERNAL_SECRET: options.missingSecret ? '' : 'configured' } },
    require(id: string) { assert.ok(id in dependencies); return dependencies[id] },
  })
  return { calls, submit: (body: unknown, contentType = 'application/json') => module.exports.POST(new Request('https://web.test/api/ai/workbooks/prepare', {
    method: 'POST', headers: { 'Content-Type': contentType, 'x-lumiere-actor-token': 'caller-input-ignored' }, body: JSON.stringify(body),
  })) }
}

test('Assistant preparation passes only the verified company and actor to the fixed review route', async () => {
  const f = fixture()
  const res = await f.submit({ workbookId, companyId: 42 })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store')
  assert.equal((await res.json()).workbookId, workbookId)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].path, `/v1/internal/harness/sales-workbooks/${workbookId}/prepare`)
  assert.equal(f.calls[0].init.body, undefined)
  const headers = new Headers(f.calls[0].init.headers)
  assert.equal(headers.get('x-lumiere-actor-identity'), actor)
  assert.equal(headers.get('x-lumiere-actor-token'), 'session')
  assert.equal(headers.get('x-lumiere-company-id'), '42')
  assert.equal(headers.get('x-lumiere-organization-id'), '7')
})

test('malformed targets, write instructions, forged authority and out-of-scope requests never dispatch', async () => {
  for (const body of [
    { workbookId: '../apply', companyId: 42 }, { workbookId, companyId: 1.5 },
    { workbookId, companyId: 42, approve: true }, { workbookId, companyId: 42, actorIdentity: actor },
  ]) {
    const f = fixture()
    assert.equal((await f.submit(body)).status, 400)
    assert.equal(f.calls.length, 0)
  }
  const f = fixture({ companyDenied: true })
  assert.equal((await f.submit({ workbookId, companyId: 42 })).status, 403)
  assert.equal(f.calls.length, 0)
  const g = fixture({ missingSecret: true })
  assert.equal((await g.submit({ workbookId, companyId: 42 })).status, 503)
  assert.equal(g.calls.length, 0)
  const h = fixture()
  assert.equal((await h.submit({ workbookId, companyId: 42 }, 'text/plain')).status, 415)
  assert.equal(h.calls.length, 0)
})

test('stale reviews stay actionable without exposing upstream details', async () => {
  const f = fixture({ upstreamStatus: 409 })
  const res = await f.submit({ workbookId, companyId: 42 })
  assert.equal(res.status, 409)
  assert.match((await res.json()).error, /guided import/)
})
