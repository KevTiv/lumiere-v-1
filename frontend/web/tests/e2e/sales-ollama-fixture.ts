import { once } from "node:events"
import { createServer } from "node:http"

import { expect } from "@playwright/test"

/**
 * Optional loopback Ollama substitute for the disposable Sales rehearsal.
 * By default only model inference is deterministic. The authenticated request, Sales
 * selection checks, spend gate, approvals and ERP mutations run normally.
 */
export async function withSalesProvider<T>(
  companyId: number, reference: string, run: () => Promise<T>,
  // Only the opt-in provider qualification uses an alternate completion.
  complete?: (request: unknown) => Promise<unknown>,
): Promise<T> {
  const setting = process.env.E2E_SALES_OLLAMA_PORT
  if (!setting) {
    if (complete) throw new Error("A qualification requires the loopback Sales listener")
    return run()
  }
  const port = Number(setting)
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      process.env.OLLAMA_URL !== `http://127.0.0.1:${port}` ||
      new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1").hostname !== "127.0.0.1") {
    throw new Error("The Sales Ollama fixture requires an explicit matching loopback OLLAMA_URL and a loopback web app")
  }

  let completions = 0
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/api/chat") return res.writeHead(404).end()
    try {
      let body = ""
      req.setEncoding("utf8")
      for await (const chunk of req) {
        body += chunk
        if (body.length > 1_000_000) return res.writeHead(413).end()
      }
      const request = JSON.parse(body)
      const { messages, model } = request
      const prompt = messages.findLast((message: { role: string }) => message.role === "user")?.content
      // Parse the one supported fixture sentence. Never answer unrelated prompts.
      const fields = /customer ID (\d+), pricelist ID (\d+), currency ID (\d+), warehouse ID (\d+)\. Add (\d+) of product ID (\d+) in sales unit ID (\d+)\. Use the pricelist price and client_order_ref ([\w-]+)\./.exec(prompt)
      if (!fields || fields[8] !== reference || !prompt.includes(`Company id: ${companyId}`) ||
          !prompt.includes("create_sale_order")) return res.writeHead(422).end()
      completions++
      if (complete) {
        const response = await complete(request)
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(response))
      }
      const [, partner_id, pricelist_id, currency_id, warehouse_id, quantity, product_id, uom_id] = fields.map(Number)
      const draft = {
        reducer_name: "create_sale_order",
        params_json: {
          company_id: companyId, partner_id, pricelist_id, currency_id, warehouse_id,
          client_order_ref: reference, order_lines: [{ product_id, uom_id, quantity }],
        },
        confidence: 1, warnings: [], summary: "Review this quotation.",
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        model, done: true, done_reason: "stop", prompt_eval_count: 128, eval_count: 64,
        message: { role: "assistant", content: JSON.stringify({ drafts: [draft] }) },
      }))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(port, "127.0.0.1")
  try {
    await once(server, "listening")
    const result = await run()
    expect(completions, "The original turn and its retries must use exactly one completion").toBe(1)
    return result
  } finally {
    server.close()
  }
}
