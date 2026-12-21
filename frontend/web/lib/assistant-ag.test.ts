import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { WITHHELD_ANSWER_NOTICE } from "@lumiere/erp-shared/ai-withheld-notice"
import { identity, replayResponse, sdkClient, wire } from "../tests/fixtures/assistant-chat"
import * as contract from "./assistant-ag"
import fixture from "../tests/fixtures/assistant-document.json"
import { assistantHistoryResult, assistantSetupFailure, boundedAssistantBody, coordinateAssistantTurn, assistantAnswer } from "./assistant-turn"
import { parseStoredChatRunId } from "@lumiere/query-hooks/action-draft-intent"
import { saveAssistantHistory } from "./assistant-history"

const { json, request, requestId, turnId, receipt, failure } = fixture
const support = "x-lumiere-ai-request-id"
// Exercise the actual Next handler with only the session, scoped preparation
// and Rust boundary replaced. No credentials, storage or paid requests.
async function route(gatewayError = false) {
  const calls: string[] = []
  const script = ts.transpileModule(readFileSync(new URL("../app/api/ai/rag/proxy.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const deps: Record<string, unknown> = {
    "next/server": { NextResponse: Response },
    "@/lib/assistant-ag": contract,
    "@/lib/assistant-turn": { boundedAssistantBody },
    "@tanstack/ai": await import("@tanstack/ai"),
    "../_lib/route-helpers": { requireAiRouteContext: async () => ({ ok: true, context: { orgId: 7 } }) },
    "../_lib/rag-request": {
      parseRagRequest: async (req: Request) => ({ ok: true, body: await req.json() }),
      prepareRagPayload: async ({ body }: { body: object }) => ({ ok: true, payload: { ...body, company_id: 12 } }),
    },
    "@/lib/ai-gateway-server": {
      fetchAiGatewayResponse: async (path: string) => {
        calls.push(path)
        if (gatewayError) return Response.json(failure.body, { status: failure.status })
        return Response.json(json)
      },
    },
  }
  const handlers = {} as { proxyRag: (request: Request, mode: string) => Promise<Response> }
  runInNewContext(script.outputText, {
    exports: handlers, require: (id: string) => deps[id], Response, crypto,
  })
  return { calls, proxy: handlers.proxyRag }
}

test("TanStack owns the POST, multi-turn delivery and run identity across modules", async t => {
  const { proxy, calls } = await route()
  const { client, ask } = await sdkClient()
  t.after(() => client.dispose())
  const requests = [
    request,
    { ...request, query: "Next question", ui_context: { module: "sales", route: "/sales" }, include_types: ["order"] },
    { ...request, attachments: [{ name: "notes.txt", text: "notes" }] },
    { ...request, guide_refs: [{ guideId: "123", revision: 1 }] },
    { ...request, import_task_refs: [{ taskId: "a".repeat(32), companyId: "12" }] },
  ]
  const runs = new Set<string>()
  const requestsById = new Set<string>()
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/ai/rag/stream")
    assert.deepEqual(JSON.parse(String(init.body)), requests[calls.length])
    runs.add(identity(init.headers!).runId)
    const response = await proxy(new Request("https://example.test" + path, init), "sse")
    requestsById.add(response.headers.get(support)!)
    assert.match(response.headers.get(support)!, /^[0-9a-f-]{36}$/)
    assert.match(response.headers.get("cache-control")!, /no-store/)
    assert.equal(response.headers.get("content-type"), "text/event-stream")
    return response
  })
  for (const body of requests) {
    const extra = { ...body, messages: ["SECRET"], tools: ["write"], stdb_token: "SECRET" }
    const reply = await ask(extra)
    assert.deepEqual(reply, { ...assistantAnswer(json), requestId: reply.requestId })
    assert.ok(requestsById.delete(reply.requestId))
    assert.equal(reply.run_id, receipt.runId)
    const roles: string[] = []
    assert.equal(await saveAssistantHistory({
      isCurrent: () => true, ensureSession: async () => {},
      appendUser: async () => { roles.push("user") }, appendAssistant: async () => { roles.push("assistant") },
    }), "saved")
    assert.deepEqual(roles, receipt.roles)
    const saved = assistantHistoryResult(reply.verification, JSON.stringify({ turnId }), { runId: reply.run_id, requestId: reply.requestId })
    assert.equal(saved.status, receipt.status)
    assert.equal(parseStoredChatRunId(saved.metadata), receipt.runId)
    assert.equal(JSON.parse(saved.metadata!).requestId, reply.requestId)
    for (const sdkId of runs) assert.ok(!saved.metadata!.includes(sdkId))
    assert.equal(client.getMessages().length, 2)
  }
  assert.equal(runs.size, requests.length)
  assert.deepEqual(calls, requests.map(() => "/v1/rag"))
})

test("missing stream identity fails before dispatch and direct JSON clients still work", async () => {
  const { proxy, calls } = await route()
  const send = (mode: string) => proxy(new Request("https://example.test", { method: "POST", body: JSON.stringify(request) }), mode)
  assert.equal((await send("sse")).status, 400)
  assert.deepEqual(calls, [])
  assert.deepEqual(await (await send("json")).json(), json)
  assert.deepEqual(calls, ["/v1/rag"])
})

test("a typed setup failure keeps its support ID with no redispatch", async () => {
  const { proxy, calls } = await route(true)
  await assert.rejects(replayResponse(async init => {
    const response = await proxy(new Request("https://example.test", init), "sse")
    assert.equal(response.status, failure.status)
    assert.ok(response.headers.has(support))
    return response
  }), error => assistantSetupFailure(error)?.recoveryPath === failure.body.recovery_path)
  assert.deepEqual(calls, ["/v1/rag"])
})

test("SDK assembles multiple deltas and split UTF-8 while retaining qualified evidence", async () => {
  const verification = { ...json.verification, outcome: "qualified", limitations: ["Only the sample policy"] }
  const reply = await replayResponse(async init => {
    const response = await wire({ ...json, verification, transcript: "SECRET",
      sources: [{ ...json.sources[0], internal: "SECRET" }], provenance: { ...json.provenance, internal: "SECRET" } }, init.headers!)
    const text = await response.text()
    assert.doesNotMatch(text, /SECRET/)
    const finished = JSON.parse(text.trim().split("\n").at(-1)!.slice(6))
    assert.deepEqual(finished.result.metadata.provenance, json.provenance)
    const chunks = text.replace(/^data: .*"TEXT_MESSAGE_CONTENT".*$/m, line => fixture.sseDeltas.map(delta =>
      "data: " + JSON.stringify({ ...JSON.parse(line.slice(6)), delta })).join("\n\n"))
    const bytes = new TextEncoder().encode(chunks)
    return new Response(new ReadableStream({ start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
      c.close()
    } }), response)
  })
  assert.equal(reply.answer, json.answer)
  assert.deepEqual(reply.verification?.limitations, verification.limitations)
  assert.deepEqual(reply.sources, json.sources)
})

test("never transmits withheld candidates or claim text", async () => {
  for (const outcome of ["blocked", "requires_review"]) {
    const result = await replayResponse(async init => {
      const response = await wire({ ...json, answer: "SECRET", verification: { ...json.verification, outcome } }, init.headers!)
      const text = await response.clone().text()
      assert.ok(!text.includes("SECRET") && !text.includes(json.answer))
      return response
    })
    assert.equal(result.answer, WITHHELD_ANSWER_NOTICE + ".")
    const saved = assistantHistoryResult(result.verification, null, { runId: result.run_id, requestId: result.requestId })
    assert.equal(saved.status, "failed")
    assert.equal(parseStoredChatRunId(saved.metadata), receipt.runId)
  }
})

test("synthetic finishes, stale identifiers, truncated text, invalid bytes and malformed events fail closed", async t => {
  const warnings: unknown[] = []
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args))
  for (const corrupt of [
    (s: string) => s.slice(0, s.lastIndexOf("data: ")),
    (s: string) => s.replace('"result":', '"missing":'),
    (s: string) => s.replace(/"runId":"[^"]+"/, '"runId":"stale"'),
    (s: string) => s.replace(requestId, crypto.randomUUID()),
    (s: string) => s.replace(turnId, crypto.randomUUID()),
    (s: string) => s.replace("finance", "fin"),
    (s: string) => s.replace('"persisted"', '"unknown"'),
    (s: string) => s.replace('"run_id":31', '"run_id":"run-sdk"'),
    (s: string) => s.replace('"run_id"', '"missing_run_id"'),
    (s: string) => s.replace("TEXT_MESSAGE_END", "RUN_ERROR"),
    () => Uint8Array.of(0xff),
    () => "data: " + "x".repeat(1024 * 1024),
  ]) {
    await assert.rejects(replayResponse(async init => {
      const response = await wire(json, init.headers!)
      return new Response(corrupt(await response.text()), response)
    }))
  }
  await assert.rejects(replayResponse(async init => {
    const response = await wire(json, init.headers!)
    response.headers.set(support, "refund")
    return response
  }))
  assert.match(JSON.stringify(warnings), new RegExp(requestId))
  assert.doesNotMatch(JSON.stringify(warnings), /finance lead|refund|sample policy/)
})

test("model runs require durable identifiers in both transports, even when a model uses only live sources", async () => {
  const sources = [{ kind: "live", trust: "authoritative", instruction_trust: "untrusted", score: 1,
    entity_type: "product", entity_id: "1", text_snippet: "Sample product" }]
  for (const invalid of [{ run_id: 0 }, { run_id: -1 }, { run_id: 1.1 }, { run_id: "31" }, { run_id: 2 ** 53 },
    { run_id: undefined }, { agent_id: undefined },
    { run_id: undefined, model: undefined, provider: undefined, agent_id: undefined, sources },
  ]) {
    const raw = { ...json, ...invalid }
    assert.throws(() => contract.gatedReply(raw))
    await assert.rejects(replayResponse(Response.json(raw, { headers: { [support]: requestId } }), true))
  }
  assert.equal(parseStoredChatRunId(JSON.stringify({ runId: "run-tanstack", requestId, turnId })), undefined)
})

test("bounds reads before completion and requires both verdict and provenance on model runs", async () => {
  for (const invalid of [{ sources: [{}] }, { verification: undefined }, { provenance: undefined },
    { provenance: { ...json.provenance, claimIds: [-1] } }, { answer: "x".repeat(262145) }]) {
    assert.throws(() => contract.gatedReply({ ...json, ...invalid }))
  }
  const size = 1024 * 1024
  const allowed = new Response(boundedAssistantBody(new Response("x".repeat(size) + "\n\n"), true))
  assert.equal((await allowed.text()).length, size + 2)
  const oversized = new Response(boundedAssistantBody(new Response("x".repeat(size + 1)), true))
  await assert.rejects(oversized.text(), /Oversized event/)
  await assert.rejects(new Response(boundedAssistantBody(new Response("x".repeat(4 * size + 1)))).text(), /Oversized reply/)
})

test("a pending SDK request blocks repeat sends, cancels even an idle body and isolates another chat", async t => {
  const a = await sdkClient(), b = await sdkClient()
  t.after(() => { a.client.dispose(); b.client.dispose() })
  const waiting = Promise.withResolvers<void>()
  let calls = 0, cancelled = false
  t.mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) => {
    calls++
    if (calls > 1) return wire(json, init.headers!)
    return new Response(new ReadableStream({ pull() { waiting.resolve() }, cancel() { cancelled = true } }),
      { headers: { [support]: requestId, "content-type": "text/event-stream" } })
  })
  const controller = new AbortController()
  const pending = a.ask(request, controller.signal)
  await waiting.promise
  assert.ok(a.client.getIsLoading())
  await assert.rejects(a.ask())
  const other = b.ask(request)
  controller.abort()
  await assert.rejects(pending)
  assert.equal((await other).answer, json.answer)
  assert.equal(calls, 2)
  assert.ok(cancelled)
  assert.equal(a.client.getIsLoading(), false)
})

test("a late scoped result cannot be saved after access changes", async () => {
  let current = true
  const turn = await coordinateAssistantTurn({
    isCurrent: () => current, answer: async () => {
      const answer = await replayResponse(init => wire(json, init.headers!))
      current = false
      return answer
    },
  })
  assert.deepEqual(turn, { kind: "scope_changed" })
})

test("record and spreadsheet turns use the JSON endpoint once with only the allowed fields", async t => {
  const calls: unknown[] = []
  const { client, ask } = await sdkClient()
  t.after(() => client.dispose())
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/ai/rag")
    calls.push(JSON.parse(String(init.body)))
    return Response.json(json, { headers: { [support]: requestId } })
  })
  const record = { ...request, ui_context: { module: "documents", explicit_record: true as const } }
  const selection = { companyId: 42, query: "Explain the selected spreadsheet cells.", spreadsheet_selection: {
    documentId: "1", versionId: "2", current: true, checksum: "sample", sheetName: "Sheet",
    firstRow: 1, lastRow: 1, firstColumn: 1, lastColumn: 1,
  } }
  for (const body of [record, selection]) {
    const answer = await ask(body)
    assert.equal(answer.answer, json.answer)
    assert.equal(answer.run_id, receipt.runId)
    assert.equal(answer.requestId, requestId)
  }
  assert.deepEqual(calls, [record, selection])
})
