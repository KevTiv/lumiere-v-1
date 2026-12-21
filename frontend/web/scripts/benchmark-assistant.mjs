// Run from frontend/web with node --import tsx scripts/benchmark-assistant.mjs.
// Use the exact same React build and inputs for both paths.
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { relative } from "node:path"
import { gzipSync } from "node:zlib"
import { chromium } from "playwright"
import fixture from "../tests/fixtures/assistant-document.json" with { type: "json" }

const { build } = createRequire(import.meta.resolve("tsx"))("esbuild")
const base = "b17b3c2b08d24b1f8469bddaa4440e207e3e2a41"
const { json, requestId, turnId, sseDeltas } = fixture
const { answer, ...metadata } = json
const legacy = sseDeltas.map(delta => `event: delta\ndata: ${delta}\n\n`).join("")
  + `event: sources\ndata: ${JSON.stringify(metadata)}\n\nevent: done\ndata: {}\n\n`
const { replyEvents } = await import("../lib/assistant-ag.ts")
const { toServerSentEventsResponse } = await import("@tanstack/ai")
async function recorded(sample) {
  const events = await replyEvents(sample.json, { turnId, threadId: "sample-thread-id", runId: "sample-run-id" }, sample.requestId)
  return toServerSentEventsResponse(events).text()
}
const encoded = await recorded(fixture)

async function bundle(original) {
  const built = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/profiling"
        import { Profiler, useState } from "react"
        import { AIChatPanel } from "../packages/ui/src/ai-chat/ai-chat-panel"
        ${original ? 'import { readAssistantReply } from "./lib/assistant-turn"' : 'import { useAssistantChat } from "./lib/use-assistant-chat"'}
        const root = createRoot(document.body.appendChild(document.createElement("main")))
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
        const get = name => document.querySelector('[data-testid="erp-ai-chat-' + name + '"]')
        window.replay = async (fixture, wire) => {
          const { request, turnId, requestId, json } = fixture
          let commits = 0, start, status, text, complete, sends = 0
          const finished = Promise.withResolvers()
          let requests = 0
          window.fetch = async (path, init) => {
            requests++
            if (path !== "/api/ai/rag/stream" || JSON.parse(init.body).query !== request.query) throw Error("Unexpected request")
            const headers = new Headers(init.headers)
            await frame()
            return new Response(wire.replaceAll(turnId, headers.get("x-lumiere-chat-turn"))
              .replaceAll("sample-thread-id", headers.get("x-lumiere-chat-thread"))
              .replaceAll("sample-run-id", headers.get("x-lumiere-chat-run")), { headers: {
              "content-type": "text/event-stream", "x-lumiere-ai-request-id": requestId,
            }})
          }
          function Host() {
            ${original ? '' : 'const chat = useAssistantChat("scope"); useAssistantChat("scope")'}
            const [projection, setProjection] = useState()
            async function send(question, turn) {
              sends++
              const id = ${original} ? turn.turnId : turn
              let pending = { id, userText: question, timestamp: new Date(), settled: false, content: "" }
              setProjection(pending)
              let reply
              if (${original}) {
                await frame()
                reply = await readAssistantReply(new Response(wire, { headers: {
                  "content-type": "text/event-stream", "x-lumiere-ai-request-id": requestId,
                } }), "sse", value => {
                  pending = { ...pending, content: pending.content + value }
                  requestAnimationFrame(() => setProjection(pending))
                  turn.onDelta(value)
                })
              } else {
                reply = await chat.ask(request, id, new AbortController().signal)
              }
              await frame()
              if (!${original}) chat.clear()
              const result = { content: reply.answer, sources: reply.sources, runId: reply.run_id }
              setProjection({ ...pending, settled: true, reply: result })
              return result
            }
            return <AIChatPanel open onClose={() => {}} context={{companyId: request.companyId}} conversationKey="thread"
              turnProjection={${original} || !projection || projection.settled ? projection : { ...projection, content: chat.text(projection.id) }} sendPending={projection?.settled === false}
              turnProgress={projection?.settled === false && (${original} || chat.isLoading) ? "answering" : undefined}
              ${original ? 'onStreamMessage' : 'onSendMessage'}={send} />
          }
          root.render(<Profiler id="panel" onRender={() => { if (start) commits++ }}><Host /></Profiler>)
          await frame()
          await frame()
          const input = get("input")
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, request.query)
          input.dispatchEvent(new Event("input", { bubbles: true }))
          await frame()
          const observer = new MutationObserver(() => {
            const now = performance.now() - start
            const row = get("message-assistant")
            if (document.body.textContent.includes("aiChat.progress.")) status ??= now
            if (row?.textContent.includes(json.answer)) text ??= now
            if (text && row?.textContent.includes("Sample policy")) {
              complete = now
              observer.disconnect()
              finished.resolve()
            }
          })
          observer.observe(document.body, { childList: true, subtree: true, characterData: true })
          start = performance.now()
          get("send").click()
          await Promise.race([finished.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("Replay timed out " + document.body.textContent.slice(-500))), 3000))])
          if ((!${original} && requests !== 1) || !status || sends !== 1 || commits < 1 || document.querySelectorAll('[data-testid="erp-ai-chat-message-assistant"]').length !== 1) throw Error(JSON.stringify({ status, sends, commits }))
          const link = get("message-assistant").querySelector('a[href^="/ai-harness?"]')
          if (link?.getAttribute("href") !== "/ai-harness?runId=" + json.run_id + "&companyId=" + request.companyId)
            throw Error("The Inspect run link lost the model run or company")
          return { commits, status, text, complete }
        }`,
    },
    bundle: true, format: "esm", splitting: true, minify: true, write: false, outdir: "bench",
    tsconfig: "tsconfig.json", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "fixture", setup(api) {
      api.onResolve({ filter: /^@lumiere\/i18n$/ }, () => ({ path: "translation", namespace: "fixture" }))
      api.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: 'export const i18n={t:key=>key}; export const useTranslation=()=>({t:i18n.t,i18n})',
      }))
      if (original) api.onLoad({ filter: /\/(ai-chat-panel\.tsx|assistant-turn\.ts)$/ }, ({ path }) => ({
        contents: execFileSync("git", ["show", base + ":frontend/" + relative("..", path)], { encoding: "utf8" }),
        loader: path.endsWith("tsx") ? "tsx" : "ts",
      }))
    }}],
  })
  return new Map(built.outputFiles.map(file => ["/" + relative("bench", file.path), file.contents]))
}
const bundles = [await bundle(true), await bundle(false)]
const iterations = Number(process.env.TAI_SAMPLES || 30)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  console.log("Chromium", browser.version(), "samples per path", iterations)
  const rows = { baseline: [], tanstack: [] }
  async function replay(context, mode, sample = fixture, wire = encoded) {
    const files = bundles[Number(mode !== "baseline")]
    const page = await context.newPage()
    page.on("pageerror", e => console.error(e.message))
    let gzip = 0
    await page.route("**/*", route => {
      const path = new URL(route.request().url()).pathname
      if (path === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><script type=module src="/stdin.js"></script>' })
      if (!files.has(path)) return route.abort()
      const body = Buffer.from(files.get(path))
      gzip += gzipSync(body).length
      return route.fulfill({ contentType: "text/javascript", body })
    })
    await page.goto("https://fixture.invalid/")
    const metrics = await page.evaluate(args => window.replay(...args), [sample, mode === "baseline" ? legacy : wire])
    await page.close()
    return { gzip, ...metrics }
  }
  const tabs = await browser.newContext()
  const other = structuredClone(fixture)
  other.json.answer = "Second tab sample answer."
  other.json.run_id = 71
  other.request.companyId = 24
  other.request.chat_session_key = "another-thread"
  other.requestId = crypto.randomUUID()
  const otherWire = await recorded(other)
  await Promise.all([replay(tabs, "tanstack"), replay(tabs, "tanstack", other, otherWire)])
  await tabs.close()
  console.log("Two concurrent tabs each rendered one matching reply.")
  for (let i = -1; i < iterations; i++) {
    for (const [mode, samples] of Object.entries(rows)) {
      const context = await browser.newContext()
      const metrics = await replay(context, mode)
      if (i >= 0) samples.push(metrics)
      await context.close()
    }
  }
  for (const [name, samples] of Object.entries(rows)) {
    console.log(name, Object.fromEntries(Object.keys(samples[0]).map(key => {
      const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b)
      return [key, [0.5, 0.95].map(p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1)))]
    })))
  }
} finally {
  await browser.close()
}
