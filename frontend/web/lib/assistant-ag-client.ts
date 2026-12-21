import type { ChatFetcher, UIMessage, UseChatReturn } from "@tanstack/ai-react"
import type { StreamChunk } from "@tanstack/ai"
import type { AiRagRequest } from "@lumiere/query-hooks/hooks/ai-memory"
import { httpResponseError } from "@lumiere/api-client/response-error"
import { isWithheldAnswerNotice } from "@lumiere/erp-shared/ai-withheld-notice"
import { replyEvents, supportId, terminal } from "./assistant-ag"
import { projectAssistantMetadata, assistantOutputWithheld, assistantRagPath, boundedAssistantBody, MAX_ASSISTANT_ANSWER_LENGTH, ragRequestBody } from "./assistant-turn"

type Turn = {
  request: AiRagRequest
  id: string
  sdkRunId?: string
  requestId?: string
  length: number
  result?: unknown
  message?: UIMessage
  error?: Error
}

export function assistantText(message?: UIMessage) {
  return message?.role === "assistant" ? message.parts.filter(part => part.type === "text").map(part => part.content).join("") : ""
}

/** Bind the SDK run to exactly one ERP request. The SDK transcript, tools and
 * forwarded properties are never part of the gateway payload. */
export function assistantTransport() {
  const threadId = crypto.randomUUID()
  let active: Turn | undefined
  const fetcher: ChatFetcher = async ({ runId }, { signal }) => {
    const turn = active
    if (!turn || turn.sdkRunId) throw new Error("Unbound or repeated chat request")
    turn.sdkRunId = runId
    const { request, id: turnId } = turn
    const json = request.ui_context?.explicit_record === true || !!request.spreadsheet_selection
    const response = await fetch(assistantRagPath(json), {
      method: "POST", signal, body: ragRequestBody(request),
      headers: {
        "Content-Type": "application/json", "x-lumiere-chat-thread": threadId,
        "x-lumiere-chat-turn": turnId, "x-lumiere-chat-run": runId,
      },
    })
    const support = supportId.safeParse(response.headers.get("x-lumiere-ai-request-id"))
    if (support.success) turn.requestId = support.data
    const body = response.body && boundedAssistantBody(response, response.ok && !json, signal)
    const bounded = new Response(body, response)
    if (!response.ok) throw await httpResponseError(bounded, "Assistant request rejected")
    const expected = json ? "application/json" : "text/event-stream"
    if (!body || !turn.requestId || response.headers.get("content-type")?.split(";")[0] !== expected) {
      await body?.cancel()
      throw new Error("Invalid assistant response")
    }
    return json ? replyEvents(await bounded.json(), { turnId, threadId, runId }, turn.requestId) : bounded
  }

  const options = {
    threadId, fetcher, queue: { whenBusy: "drop" as const },
    onChunk(chunk: StreamChunk) {
      const turn = active
      if (!turn) return
      if (chunk.type === "RUN_STARTED" || chunk.type === "RUN_FINISHED") {
        if (chunk.runId !== turn.sdkRunId || chunk.threadId !== threadId) throw new Error("Mismatched chat run")
        if (chunk.type === "RUN_FINISHED") turn.result = chunk.result
      } else if (chunk.type === "TEXT_MESSAGE_START" || chunk.type === "TEXT_MESSAGE_CONTENT" || chunk.type === "TEXT_MESSAGE_END") {
        if (chunk.messageId !== `${turn.id}:assistant`) throw new Error("Mismatched reply")
        if (chunk.type === "TEXT_MESSAGE_CONTENT") turn.length += chunk.delta.length
        if (turn.length > MAX_ASSISTANT_ANSWER_LENGTH) throw new Error("Oversized answer")
      } else throw new Error("Unexpected chat event")
    },
    onFinish(message: UIMessage) { if (active) active.message = message },
    onError(error: Error) { if (active) active.error = error },
  }

  async function ask(chat: Pick<UseChatReturn, "sendMessage" | "clear" | "stop">, request: AiRagRequest, id: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (active) throw new Error("A chat reply is already pending")
    const turn: Turn = { request, id, length: 0 }
    chat.clear()
    active = turn
    signal.addEventListener("abort", chat.stop, { once: true })
    try {
      await chat.sendMessage(request.query)
      signal.throwIfAborted()
      if (turn.error) throw turn.error
      // An SDK-generated finish on clean EOF carries no verified result.
      const end = terminal.parse(turn.result)
      const answer = assistantText(turn.message)
      if (!answer.trim() || end.turnId !== id || end.requestId !== turn.requestId || turn.message?.id !== `${id}:assistant`
        || end.length !== turn.length || end.length !== answer.length) throw new Error("Incomplete assistant reply")
      const reply = { ...projectAssistantMetadata(end.metadata), answer, requestId: end.requestId }
      if (assistantOutputWithheld(reply.verification) && !isWithheldAnswerNotice(answer)) throw new Error("Invalid withheld reply")
      console.info("[ai.chat] reply_confirmed", { requestId: turn.requestId, modelRunId: reply.run_id, sourceCount: reply.sources.length })
      return reply
    } catch (error) {
      console.warn("[ai.chat] reply_rejected", { requestId: turn.requestId, aborted: signal.aborted })
      throw error
    } finally {
      signal.removeEventListener("abort", chat.stop)
      active = undefined
    }
  }
  return { options, ask }
}
