import type { StreamChunk } from "@tanstack/ai"
import { z } from "zod"
import { WITHHELD_ANSWER_NOTICE } from "@lumiere/erp-shared/ai-withheld-notice"
import { assistantMetadata, assistantOutputWithheld, MAX_ASSISTANT_ANSWER_LENGTH } from "./assistant-turn"

const id = z.number().int().positive().safe()
const text = z.string()
const ref = z.object({ kind: text.min(1), id: text.min(1) })
const provenance = z.object({
  persisted: z.boolean(), persistenceReason: text.optional(), contributionId: id.optional(), claimIds: id.array().optional(),
  citations: ref.array(),
  claims: z.object({
    text, supportRefs: ref.array(), verificationMethod: text, verificationOutcome: text, limitations: text.array().optional(),
    passageSupport: ref.extend({ source_version: text, passage_key: text }).array().optional(),
  }).array(),
  calculations: z.object({
    label: text, op: z.enum(["sum", "difference", "product", "ratio"]), operands: z.number().finite().array(),
    claimed_result: z.number().finite(), verificationMethod: text, verificationOutcome: text,
  }).array().optional(),
})

// Strip unknown fields before sending the authorized evidence to the browser.
const ragMetadata = assistantMetadata.extend({
  sources: assistantMetadata.shape.sources.element.required({ score: true, instruction_trust: true }).array(),
  agent_id: id.optional(), provider: text.optional(), provenance: provenance.optional(),
  retrieval_degraded: z.boolean(), guide_retrieval_degraded: z.boolean(), earlier_context_unavailable: z.boolean(),
}).superRefine((data, ctx) => {
  // Rust always issues both durable IDs for generation, including withheld
  // answers. A TanStack run ID only identifies a delivery attempt.
  const { run_id, agent_id, verification, provenance, sources } = data
  if (run_id && agent_id && verification && provenance) return
  if (!run_id && !agent_id && data.provider === undefined && data.model === undefined) {
    // The only model-free replies are context/guide hints and exact record reads.
    if (!sources.length && !verification && !provenance && (data.context_recovery || data.related_guides?.length)) return
    const [source] = sources
    const citation = provenance?.citations[0]
    if (sources.length === 1 && source?.kind === "live" && source.trust === "authoritative"
      && source.entity_type && source.entity_id && provenance?.persisted === false
      && provenance.citations.length === 1 && citation?.kind === "live_snapshot"
      && citation.id === `${source.entity_type}:${source.entity_id}`
      && verification?.methods.length === 1 && verification.methods[0] === "deterministic"
      && !assistantOutputWithheld(verification)) return
  }
  ctx.addIssue({ code: "custom", message: "Missing or inconsistent model run and evidence" })
})
export const supportId = text.uuid()
export const terminal = z.object({
  version: z.literal(1), route: z.literal("rag"), turnId: text.uuid(), requestId: supportId,
  length: z.number().int().positive().max(MAX_ASSISTANT_ANSWER_LENGTH), metadata: ragMetadata,
})

export function gatedReply(raw: unknown) {
  const data = ragMetadata.parse(raw)
  const { answer } = z.object({ answer: text.max(MAX_ASSISTANT_ANSWER_LENGTH) }).parse(raw)
  const { verification } = data
  if (assistantOutputWithheld(verification)) {
    const notice = verification?.reason ? `${WITHHELD_ANSWER_NOTICE}: ${verification.reason}` : `${WITHHELD_ANSWER_NOTICE}.`
    return { answer: notice, data: { ...data, provenance: { persisted: false, claims: [], citations: [] } } }
  }
  if (!answer.trim()) throw new Error("Empty assistant answer")
  return { answer, data }
}

export const chatIdentity = z.object({
  turnId: text.uuid(), threadId: text.regex(/^[a-zA-Z0-9_-]{1,128}$/), runId: text.regex(/^[a-zA-Z0-9_-]{1,128}$/),
})
export type ChatIdentity = z.infer<typeof chatIdentity>

/** The same verified events feed TanStack's SSE encoder and its JSON fetcher. */
export async function replyEvents(raw: unknown, { turnId, threadId, runId }: ChatIdentity, requestId: string) {
  const { EventType } = await import("@tanstack/ai")
  const { answer, data } = gatedReply(raw)
  const result = { version: 1, route: "rag", turnId, requestId, length: answer.length, metadata: data } satisfies z.infer<typeof terminal>
  const messageId = `${turnId}:assistant`
  async function* events(): AsyncGenerator<StreamChunk> {
    yield { type: EventType.RUN_STARTED, threadId, runId }
    yield { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" }
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: answer }
    yield { type: EventType.TEXT_MESSAGE_END, messageId }
    yield { type: EventType.RUN_FINISHED, threadId, runId, result }
  }
  return events()
}
