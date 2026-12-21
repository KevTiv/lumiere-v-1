import type { AiRagRequest } from "@lumiere/query-hooks/hooks/ai-memory"
import { mock } from "node:test"
import { assistantTransport } from "../../lib/assistant-ag-client"
import { replyEvents } from "../../lib/assistant-ag"
import fixture from "./assistant-document.json"

export async function sdkClient() {
  const { ChatClient } = await import("@tanstack/ai-react")
  const transport = assistantTransport()
  const client = new ChatClient(transport.options)
  const chat = { sendMessage: client.sendMessage.bind(client), clear: client.clear.bind(client), stop: client.stop.bind(client) }
  return {
    client, ask: (request: AiRagRequest = fixture.request, signal = new AbortController().signal) =>
      transport.ask(chat, request, fixture.turnId, signal),
  }
}

export function identity(headers: HeadersInit) {
  const sent = new Headers(headers)
  return {
    turnId: sent.get("x-lumiere-chat-turn")!, threadId: sent.get("x-lumiere-chat-thread")!, runId: sent.get("x-lumiere-chat-run")!,
  }
}

export async function wire(raw: unknown, headers: HeadersInit) {
  const { toServerSentEventsResponse } = await import("@tanstack/ai")
  return toServerSentEventsResponse(await replyEvents(raw, identity(headers), fixture.requestId), {
    headers: { "x-lumiere-ai-request-id": fixture.requestId },
  })
}

export async function replayResponse(response: Response | ((init: RequestInit) => Promise<Response>), json = false) {
  const { client, ask } = await sdkClient()
  const fetch = mock.method(globalThis, "fetch", async (_path: string, init: RequestInit) =>
    typeof response === "function" ? response(init) : response)
  try {
    const request = json ? { ...fixture.request, ui_context: { ...fixture.request.ui_context, explicit_record: true as const } } : fixture.request
    return await ask(request)
  } finally {
    client.dispose()
    fetch.mock.restore()
  }
}

export function replay(data: Record<string, unknown>, json = false) {
  const raw = {
    retrieval_degraded: false, guide_retrieval_degraded: false, earlier_context_unavailable: false,
    // Use real model IDs on simulated generation. Readbacks and recovery hints
    // supply their own complete, model-free gateway envelopes.
    ...(!data.context_recovery && !data.provenance && {
      run_id: fixture.json.run_id, agent_id: fixture.json.agent_id,
      verification: { outcome: "admitted", methods: ["deterministic"] },
      provenance: { persisted: false, claims: [], citations: [] },
    }),
    ...data,
  }
  return replayResponse(async init => json
    ? Response.json(raw, { headers: { "x-lumiere-ai-request-id": fixture.requestId } })
    : wire(raw, init.headers!), json)
}
