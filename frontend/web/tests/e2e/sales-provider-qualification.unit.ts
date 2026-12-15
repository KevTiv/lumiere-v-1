import assert from "node:assert/strict"
import test from "node:test"
import { qualification } from "./sales-provider-qualification"

const env = {
  LUMIERE_E2E: "1",
  E2E_SALES_QUALIFICATION: "local",
  STDB_HOST: "http://127.0.0.1:3000",
  LUMIERE_API_SERVER_URL: "http://127.0.0.1:3972",
  LUMIERE_AI_GATEWAY_URL: "http://127.0.0.1:3973",
  E2E_SALES_OLLAMA_PORT: "3975",
  PLAYWRIGHT_BASE_URL: "http://127.0.0.1:3974",
  OLLAMA_URL: "http://127.0.0.1:3975",
  E2E_SALES_MAX_TOKENS: "5120",
  E2E_SALES_LIVE_OLLAMA_URL: "http://127.0.0.1:11434",
}
const request = {
  model: "gemma4:e2b-mlx", stream: false,
  messages: [{ role: "user", content: "Demo" }],
  options: { temperature: 0.3, num_predict: 2048 },
}
const answer = {
  model: request.model, done: true, prompt_eval_count: 1001, eval_count: 33,
  message: { role: "assistant", content: "{}" },
}

test("unapproved targets, implicit budgets and CI never qualify for local inference", () => {
  const unexpected = async () => assert.fail("No network request is permitted during setup")
  assert.equal(qualification({ ...env, E2E_SALES_QUALIFICATION: "fixture" }, unexpected), null)
  for (const patch of [
    { LUMIERE_E2E: undefined }, { E2E_SALES_QUALIFICATION: undefined }, { CI: "1" },
    { LUMIERE_AI_GATEWAY_URL: "https://example.test" }, { STDB_HOST: undefined },
    { PLAYWRIGHT_BASE_URL: "https://example.test" }, { OLLAMA_URL: env.PLAYWRIGHT_BASE_URL },
    { E2E_SALES_OLLAMA_PORT: "4480" }, { KONG_LLM_URL: "https://example.test" },
    { E2E_SALES_MAX_TOKENS: undefined }, { E2E_SALES_MAX_TOKENS: "8192" },
    { E2E_SALES_MAX_TOKENS: "4096" }, { E2E_SALES_MAX_TOKENS: "5e3" },
  ]) assert.throws(() => qualification({ ...env, ...patch }, unexpected))
  for (const target of [
    undefined, env.OLLAMA_URL, env.PLAYWRIGHT_BASE_URL, env.STDB_HOST, env.LUMIERE_AI_GATEWAY_URL, "https://example.test",
    "http://127.0.0.1.evil.test:11434", "http://user@127.0.0.1:11434", "http://127.0.0.1:11434/",
    "http://127.0.0.1:11434?debug=1", "http://127.0.0.1:65536", "http://127.0.0.1:80",
  ]) assert.throws(() => qualification({ ...env, E2E_SALES_LIVE_OLLAMA_URL: target }, unexpected))
})

test("one bounded generation sends only the local model inputs and records synthetic metering", async () => {
  let calls = 0
  const probe = qualification(env, async (url, init) => {
    calls++
    assert.equal(url, "http://127.0.0.1:11434/api/chat")
    assert.equal(init?.redirect, "error")
    assert.deepEqual(init?.headers, { "content-type": "application/json" })
    assert.deepEqual(JSON.parse(String(init?.body)), {
      ...request, options: { temperature: 0.3, num_ctx: 4096, num_predict: 1024 },
    })
    return Response.json({ ...answer, other: "omit" })
  })!
  await assert.rejects(probe.complete({ ...request, model: "other" }))
  await assert.rejects(probe.complete({ ...request, stream: true }))
  assert.equal(calls, 0)
  const first = probe.complete({ ...request, tools: ["omit"], headers: { authorization: "omit" } })
  await assert.rejects(probe.complete(request))
  assert.deepEqual(await first, answer)
  assert.equal(calls, 1)
  assert.deepEqual(probe.usage, { calls: 1, limit: 5120, inputTokens: 1001, outputTokens: 33, syntheticUnits: 3 })
})

test("missing usage, wrong model, excess tokens and lost responses cannot pass or trigger retries", async () => {
  for (const patch of [
    { eval_count: undefined }, { prompt_eval_count: 4097 }, { eval_count: 1025 },
    { done: false }, { model: "other" }, null,
  ]) {
    let calls = 0
    const probe = qualification(env, async () => {
      calls++
      if (!patch) throw new Error("Connection lost")
      return Response.json({ ...answer, ...patch })
    })!
    await assert.rejects(probe.complete(request))
    await assert.rejects(probe.complete(request))
    assert.equal(probe.usage.syntheticUnits, null)
    assert.equal(calls, 1)
  }
})
