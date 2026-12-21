import type { ChatContextRecovery } from "@lumiere/ui/lib/ai-chat-types"
import { z } from "zod"
import { guideId, guideRevision } from "./assistant-guides"
import type { AiRagRequest } from "@lumiere/query-hooks/hooks/ai-memory"
import { HttpResponseError } from "@lumiere/api-client/response-error"
import { parseAssistantUiProposals } from "./assistant-native-actions"
import { importTaskStatuses } from "./import-task-status"

export type TurnFailure = "denied" | "unavailable" | "failed" | "outcome_unknown"
type SetupFailure = {
  code:
    | "ai_default_agent_not_provisioned"
    | "ai_surface_skill_not_provisioned"
    | "ai_retrieval_unavailable"
    | "ai_generation_source_unavailable"
    | "ai_generation_admission_unavailable"
    | "ai_skill_unavailable"
  message: string
  recoveryPath?: "/ai-skills"
}
export type AssistantTurnFailure = { kind: TurnFailure; setup?: SetupFailure; retryMessage?: string }
export type AssistantVerification = z.infer<typeof verification>
type TurnAttempt<T> = { kind: "ready"; value: T } | AssistantTurnFailure
export type AssistantTurn<A, D> = {
  answer: TurnAttempt<A>
  drafts: TurnAttempt<D[]> | { kind: "not_requested" }
}

export function turnFailure(error: unknown): TurnFailure {
  if (error instanceof HttpResponseError) {
    if (error.status === 408) return "outcome_unknown"
    if (error.status === 401 || error.status === 403) return "denied"
    if ([404, 429, 503].includes(error.status)) return "unavailable"
    if (error.status >= 400 && error.status < 500) return "failed"
  }
  // An interrupted reply cannot establish that the provider or draft write failed.
  return "outcome_unknown"
}

export function assistantSetupFailure(error: unknown): SetupFailure | undefined {
  if (!(error instanceof HttpResponseError) || error.status !== 503) return undefined

  const { code, message, recoveryPath } = error
  if (
    code !== "ai_default_agent_not_provisioned" &&
    code !== "ai_surface_skill_not_provisioned" &&
    code !== "ai_retrieval_unavailable" &&
    code !== "ai_generation_source_unavailable" &&
    code !== "ai_generation_admission_unavailable" &&
    code !== "ai_skill_unavailable"
  ) return undefined

  return { code, message, recoveryPath: aiSkillsRecoveryPath(recoveryPath) }
}

function aiSkillsRecoveryPath(value: unknown): "/ai-skills" | undefined {
  return value === "/ai-skills" ? value : undefined
}

export function parseStoredAssistantRecovery(raw: string | null | undefined) {
  if (!raw) return undefined
  try {
    return aiSkillsRecoveryPath(JSON.parse(raw)?.assistantRecoveryPath)
  } catch {
    return undefined
  }
}

function parseContextRecovery(value: unknown): ChatContextRecovery | undefined {
  if (value === "missing_context" || value === "record_unavailable" || value === "ambiguous_record" || value === "saved_import") {
    return value
  }
  return undefined
}

export function parseStoredContextRecovery(raw: string | null | undefined) {
  if (!raw) return undefined
  try {
    return parseContextRecovery(JSON.parse(raw)?.contextRecovery)
  } catch {
    return undefined
  }
}

export function withAssistantRecoveryMetadata(
  raw: string | null,
  recoveryPath: SetupFailure["recoveryPath"],
  contextRecovery?: ChatContextRecovery,
): string | null {
  if (!recoveryPath && !contextRecovery) return raw
  return JSON.stringify({
    ...(raw ? JSON.parse(raw) : {}),
    ...(recoveryPath && { assistantRecoveryPath: recoveryPath }),
    ...(contextRecovery && { contextRecovery }),
  })
}

/** Presentation coordination only. Existing server routes own all admission and effects.
 * Each callback runs once; neither partial failure nor a lost reply causes redispatch.
 */
export async function coordinateAssistantTurn<A, D>(args: {
  answer: () => Promise<A>
  drafts?: () => Promise<D[]>
  isCurrent: () => boolean
}): Promise<AssistantTurn<A, D> | { kind: "scope_changed" }> {
  if (!args.isCurrent()) return { kind: "scope_changed" }
  const attempt = async <T>(run: () => Promise<T>): Promise<TurnAttempt<T>> => {
    try { return { kind: "ready", value: await run() } }
    catch (error) {
      const setup = assistantSetupFailure(error)
      let retryMessage: string | undefined
      if (error instanceof HttpResponseError) {
        if (error.code === "ai_external_disclosure_denied" && error.status === 403) {
          retryMessage = "Your organization's privacy policy blocks this request. Use a private action for your selected records."
        } else if (error.code === "ai_turn_conflict" && error.status === 409) {
          retryMessage = "The saved request differs from this one. Check the original proposal before starting a new request."
        } else if (error.code === "ai_chat_input_too_large") {
          retryMessage = "Shorten your message before sending. You can attach a file separately."
        } else if (error.status === 429) {
          retryMessage = "The assistant is busy. Try again in a moment."
        }
      }
      return { kind: turnFailure(error), ...(setup && { setup }), ...(retryMessage && { retryMessage }) }
    }
  }
  const [answer, drafts] = await Promise.all([
    attempt(args.answer),
    args.drafts ? attempt(args.drafts) : Promise.resolve({ kind: "not_requested" } as const),
  ])
  if (!args.isCurrent()) return { kind: "scope_changed" }
  return { answer, drafts }
}

const MAX_ASSISTANT_STREAM_BYTES = 4 * 1024 * 1024
const MAX_ASSISTANT_EVENT_LENGTH = 1024 * 1024
export const MAX_ASSISTANT_ANSWER_LENGTH = 256 * 1024

export function assistantRagPath(explicitRecord: boolean) {
  return explicitRecord ? "/api/ai/rag" : "/api/ai/rag/stream"
}

/** Only the scoped question and supported references cross the gateway boundary. */
export function ragRequestBody({
  query, companyId, agent_id, include_types, limit, ui_context, guide_refs, chat_session_key,
  locale, history_refs, clear_anchors, import_task_refs, attachments, spreadsheet_selection,
}: AiRagRequest) {
  return JSON.stringify({
    query, companyId, agent_id, limit, ui_context, chat_session_key, locale, spreadsheet_selection,
    include_types: include_types?.length ? include_types : undefined,
    guide_refs: guide_refs?.length ? guide_refs : undefined,
    history_refs: history_refs?.length ? history_refs : undefined,
    clear_anchors: clear_anchors || undefined,
    import_task_refs: import_task_refs?.length ? import_task_refs : undefined,
    attachments: attachments?.length ? attachments : undefined,
  })
}

/** Bound bytes before the SDK or JSON decoder buffers them. The TanStack
 * encoder uses a single data line per event. Reject invalid UTF-8 across reads. */
export function boundedAssistantBody(response: Response, events = false, signal?: AbortSignal) {
  if (!response.body) throw new Error("Missing reply")
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let bytes = 0, eventLength = 0, previousBreak = false
  return response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > MAX_ASSISTANT_STREAM_BYTES) throw new Error("Oversized reply")
      const text = decoder.decode(chunk, { stream: true })
      if (events) for (const char of text) {
        if (char === "\n" && previousBreak) eventLength = 0
        else eventLength += char.length
        if (char !== "\r") previousBreak = char === "\n"
        if (eventLength > MAX_ASSISTANT_EVENT_LENGTH && char !== "\n") throw new Error("Oversized event")
      }
      controller.enqueue(chunk)
    },
    flush() { decoder.decode() },
  }), { signal })
}

export function assistantOutputWithheld(verification?: AssistantVerification): boolean {
  return verification?.outcome === "blocked" || verification?.outcome === "requires_review"
}

/** Persist the verdict rather than treating a successful transport as an admitted answer.
 * This browser-authored history metadata is not independent evidence or review authority.
 */
export function assistantHistoryResult(
  verification: AssistantVerification | undefined,
  metadata: string | null,
  { runId, requestId }: { runId?: number; requestId?: string } = {},
) {
  return {
    status: assistantOutputWithheld(verification) ? "failed" : "completed",
    metadata: verification || runId != null || requestId ? JSON.stringify({
      ...(metadata ? JSON.parse(metadata) : {}),
      ...(runId != null && Number.isSafeInteger(runId) && runId > 0 && { runId }),
      requestId, answerVerification: verification,
    }) : metadata,
  }
}

// Local runners and managed replies share one projection. The gateway contract
// additionally requires scores, instruction trust and evidence for generated runs.
const id = z.number().int().positive().safe()
const text = z.string()
const verification = z.object({
  outcome: z.enum(["admitted", "qualified", "requires_review", "blocked"]),
  methods: text.array(), limitations: text.array().default([]), reason: text.nullish(),
})
const source = z.object({
  kind: z.enum(["live", "passage", "activity", "web"]),
  trust: z.enum(["authoritative", "persisted", "retrieved"]),
  instruction_trust: z.literal("untrusted").optional(), text_snippet: text, score: z.number().finite().optional(),
  entity_type: text.optional(), entity_id: text.optional(), source_kind: text.optional(), passage_id: id.optional(),
  source_key: text.optional(), source_version: text.optional(), passage_key: text.optional(), content_hash: text.optional(),
  label: text.optional(), field: text.optional(), snapshot_at: text.optional(), from_anchor: z.boolean().optional(),
  url: text.optional(), fetched_at: text.optional(),
})
export const assistantMetadata = z.object({
  sources: source.array(), model: text.optional(), run_id: id.optional(), verification: verification.optional(),
  related_guides: z.object({
    guideId: text.refine(guideId), revision: z.preprocess(guideRevision, id),
    title: text.optional(), module: text.optional(),
  }).array().max(10).optional(),
  earlier_context_unavailable: z.boolean().optional(), context_recovery: z.unknown().transform(parseContextRecovery),
  ui_actions: z.unknown().transform(parseAssistantUiProposals).optional(),
  import_task_statuses: importTaskStatuses.optional(),
})

export function projectAssistantMetadata(raw: z.infer<typeof assistantMetadata>) {
  return {
    sources: raw.sources, guides: raw.related_guides, model: raw.model, run_id: raw.run_id,
    ...(raw.verification && { verification: raw.verification }),
    ...(raw.context_recovery && { contextRecovery: raw.context_recovery }),
    ...(raw.earlier_context_unavailable && { earlierContextUnavailable: true }),
    ...(raw.ui_actions && { ui_actions: raw.ui_actions }),
    ...(raw.import_task_statuses && { importTasks: raw.import_task_statuses }),
  }
}

export function assistantAnswerMetadata(value: unknown) {
  return projectAssistantMetadata(assistantMetadata.parse(value))
}

export function assistantAnswer(value: unknown) {
  const { answer } = z.object({ answer: text.max(MAX_ASSISTANT_ANSWER_LENGTH).refine(s => s.trim().length > 0) }).parse(value)
  return { ...assistantAnswerMetadata(value), answer }
}
