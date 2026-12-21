import { z } from "zod"

// The meter provisioned by e2e-seed-sales-ollama uses one synthetic unit per
// thousand tokens, rounded separately for input and output.
const model = "gemma4:e2b-mlx"
const contextTokens = 4096
const message = z.object({ role: z.enum(["system", "user"]), content: z.string().min(1) })
const completion = z.object({
  model: z.literal(model),
  stream: z.literal(false),
  messages: z.array(message).min(1),
  options: z.object({ num_predict: z.number().int().positive(), temperature: z.number().finite() }),
})
const result = z.object({
  model: z.literal(model), done: z.literal(true),
  prompt_eval_count: z.number().int().positive().max(contextTokens),
  eval_count: z.number().int().positive(),
  message: z.object({ role: z.literal("assistant"), content: z.string().min(1) }),
})

function loopback(value?: string) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(value ?? "")
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) {
    throw new Error("Use an explicit unprivileged 127.0.0.1 HTTP origin")
  }
  return match[0]
}

/** A local, already downloaded model only. One attempt, including failures.
 * No relay of auth headers, tools, images, browser cookies or provider options. */
export function qualification(env: Readonly<Record<string, string | undefined>>, send: typeof fetch = fetch) {
  const mode = env.E2E_SALES_QUALIFICATION
  if (env.LUMIERE_E2E !== "1" || env.KONG_LLM_URL || (mode !== "fixture" && mode !== "local")) {
    throw new Error("Use an isolated E2E stack with explicit fixture or local qualification")
  }
  const stack = [env.PLAYWRIGHT_BASE_URL, env.STDB_HOST, env.LUMIERE_API_SERVER_URL, env.LUMIERE_AI_GATEWAY_URL].map(loopback)
  const listener = loopback(env.OLLAMA_URL)
  if (listener !== `http://127.0.0.1:${env.E2E_SALES_OLLAMA_PORT}` || stack.includes(listener)) {
    throw new Error("Route the disposable gateway to the separate Sales listener")
  }
  if (mode === "fixture") return null
  const endpoint = loopback(env.E2E_SALES_LIVE_OLLAMA_URL)
  const limit = env.E2E_SALES_MAX_TOKENS ?? ""
  if (env.CI || stack.includes(endpoint) || endpoint === listener ||
      !/^\d{4}$/.test(limit) || Number(limit) < 4608 || Number(limit) > 6144) {
    throw new Error("Local inference needs a dedicated endpoint and a 4608–6144 token budget outside CI")
  }
  const usage = { limit: Number(limit), calls: 0, inputTokens: 0, outputTokens: 0, syntheticUnits: null as number | null }
  return {
    usage,
    async complete(request: unknown) {
      const parsed = completion.safeParse(request)
      if (!parsed.success || usage.calls) throw new Error("Unexpected or repeated inference request")
      const { messages, options } = parsed.data
      const maxOutput = Math.min(usage.limit - contextTokens, options.num_predict)
      usage.calls++
      const response = await send(`${endpoint}/api/chat`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model, stream: false, messages,
          options: { temperature: options.temperature, num_ctx: contextTokens, num_predict: maxOutput },
        }),
      })
      if (!response.ok) throw new Error("Local inference failed")
      const parsedResult = result.safeParse(await response.json())
      if (!parsedResult.success || parsedResult.data.eval_count > maxOutput) {
        throw new Error("Missing or excessive provider usage")
      }
      const answer = parsedResult.data
      usage.inputTokens = answer.prompt_eval_count
      usage.outputTokens = answer.eval_count
      usage.syntheticUnits = Math.ceil(usage.inputTokens / 1000) + Math.ceil(usage.outputTokens / 1000)
      return answer
    },
  }
}
