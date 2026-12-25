"use client"

import type { ComponentProps } from "react"
import type { AIChatPanel, ChatAction, ChatMessage, ChatMessageSourceRef } from "@lumiere/ui"
import type { ChatOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import { readOutputRequest } from "@lumiere/ui/lib/chat-outputs"
import type { AssistantActionScope } from "@lumiere/query-hooks/assistant-actions"
import { resolveAiSourceHref } from "@lumiere/query-hooks/ai-ui-context"
import { parseStoredChatActions, parseStoredChatRunId } from "@lumiere/query-hooks/action-draft-intent"
import type { AiRagSource } from "@lumiere/query-hooks/hooks/ai-memory"
import { AI_WORKSPACE_SCOPES } from "@/lib/ai-workspace-scope"
import { parseStoredGuideReferences } from "@/lib/assistant-guides"
import { parseStoredAssistantRecovery, parseStoredContextRecovery } from "@/lib/assistant-turn"
import { readRunnerReceipt } from "@/lib/local-runner-state"
import { readStoredChatAttachmentNames } from "@/lib/ai-chat-attachments"
import type { ImportPreparation } from "@/lib/import-preparation"
import { parseStoredImportTaskIds } from "@/lib/import-task-status"
import { canDisplayAssistantAction } from "@/lib/assistant-presentation-dispatcher"
import { parseNativeChatActions } from "@/lib/assistant-native-actions"
import type { useAssistantChatHistory } from "@/lib/use-assistant-chat-history"

export type SelectionImportHandler = (files: File[], preparation: ImportPreparation) => Promise<void>

export type TurnProgress = ComponentProps<typeof AIChatPanel>["turnProgress"]
export type TurnProjection = NonNullable<ComponentProps<typeof AIChatPanel>["turnProjection"]>
export type InFlightTurn = {
  controller: AbortController
  progress?: TurnProgress
  canStop?: boolean
  slot: 0 | 1
  stopped?: string
  projection?: Extract<TurnProjection, { settled: false }>
}

export const MAX_RECENT_CHAT_TURNS = 4

export function mapRagSourceToChatSource(s: AiRagSource): ChatMessageSourceRef {
  return {
    kind: s.kind,
    trust: s.trust,
    entity_type: s.entity_type,
    entity_id: s.entity_id,
    ...(s.from_anchor === true ? { from_anchor: true } : {}),
    source_kind: s.source_kind,
    source_key: s.source_key,
    source_version: s.source_version,
    passage_id: s.passage_id,
    passage_key: s.passage_key,
    content_hash: s.content_hash,
    instruction_trust: "untrusted",
    label: s.label,
    field: s.field,
    score: s.score,
    excerpt: s.text_snippet.length > 220 ? `${s.text_snippet.slice(0, 220)}…` : s.text_snippet,
    snapshot_at: s.snapshot_at,
    url: s.url,
    fetched_at: s.fetched_at,
    href: s.url ?? resolveAiSourceHref({
      entity_type: s.entity_type,
      entity_id: s.entity_id,
      source_kind: s.source_kind,
      source_key: s.source_key,
    }),
  }
}

export function parseStoredSources(raw?: string | null): ChatMessageSourceRef[] | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as ChatMessageSourceRef[]
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function dateFromStored(raw: unknown): Date {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return new Date(raw > 10_000_000_000 ? raw / 1000 : raw)
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const numeric = Number(raw)
    if (Number.isFinite(numeric)) return dateFromStored(numeric)
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return new Date()
}

export function historyModuleLabel(module: string) {
  const label = AI_WORKSPACE_SCOPES.find(option => option.pathname === `/${module}`)?.label
  return label ?? (module === "ai-assistant" ? "AI Assistant" : module.charAt(0).toUpperCase() + module.slice(1))
}

export function storedRunnerReceipt(key: string) {
  try { return readRunnerReceipt(window.sessionStorage, key) }
  catch { return undefined }
}

export function readStoredTurnId(raw?: string | null): string | undefined {
  if (!raw) return undefined
  try {
    const turnId = JSON.parse(raw)?.turnId
    return typeof turnId === "string" ? turnId : undefined
  } catch {
    return undefined
  }
}

export function withStoredTurnMetadata(
  turnId: string,
  earlierContextUnavailable: boolean | undefined,
  raw: string | null,
  importTaskIds?: string[],
  retryOfTurnId?: string,
  outputRequest?: ChatOutputRequest,
  reviewBriefTaskId?: string,
) {
  return JSON.stringify({
    ...(raw ? JSON.parse(raw) : {}),
    turnId,
    ...(earlierContextUnavailable && { earlierContextUnavailable }),
    ...(importTaskIds?.length && { importTaskIds }),
    ...(retryOfTurnId && { retryOfTurnId }),
    ...(outputRequest && { outputRequest }),
    ...(reviewBriefTaskId && { reviewBriefTaskId }),
  })
}

function storedReviewBriefTaskId(metadata?: string | null) {
  if (!metadata) return
  try {
    const taskId: unknown = JSON.parse(metadata)?.reviewBriefTaskId
    return typeof taskId === "string" && /^[a-f0-9]{32}$/.test(taskId) ? taskId : undefined
  } catch {
    return undefined
  }
}

export function mapStoredHistoryMessages(params: {
  messageRows: ReturnType<typeof useAssistantChatHistory>["messageRows"]
  orgId: number
  operatingCompanyId: number | null | undefined
  actionScope: AssistantActionScope | null
  actionContext: Parameters<typeof canDisplayAssistantAction>[0]
}): ChatMessage[] {
  const { messageRows, orgId, operatingCompanyId, actionScope, actionContext } = params
  return messageRows
    .filter((row) => String(row.organizationId ?? row.organization_id) === String(orgId)
      && String(row.companyId ?? row.company_id) === String(operatingCompanyId))
    .map((row): ChatMessage => {
      const sources = parseStoredSources(row.sourcesJson ?? row.sources_json)
      return {
        id: String(row.id),
        role:
          row.role === "user" || row.role === "assistant" || row.role === "system"
            ? row.role
            : "assistant",
        content: row.content,
        attachmentNames: readStoredChatAttachmentNames(row.metadata),
        timestamp: dateFromStored(row.createDate ?? row.create_date),
        sources,
        actions: [
          ...(parseStoredChatActions(row.metadata) ?? []),
          ...parseNativeChatActions(row.metadata, actionScope).filter(card => canDisplayAssistantAction(actionContext, card.nativeAction)),
        ] as ChatAction[],
        guides: parseStoredGuideReferences(row.metadata),
        importTaskIds: row.role === "assistant" ? parseStoredImportTaskIds(row.metadata, sources) : undefined,
        reviewBriefTaskId: row.role === "assistant" ? storedReviewBriefTaskId(row.metadata) : undefined,
        recoveryPath: parseStoredAssistantRecovery(row.metadata),
        contextRecovery: row.role === "assistant" ? parseStoredContextRecovery(row.metadata) : undefined,
        metadata: {
          model: row.model ?? undefined,
          duration:
            row.durationMs != null
              ? Number(row.durationMs)
              : row.duration_ms != null
                ? Number(row.duration_ms)
                : undefined,
          runId: parseStoredChatRunId(row.metadata),
          companyId: operatingCompanyId ?? undefined,
          turnId: row.turnId || readStoredTurnId(row.metadata),
          historyTruncated: row.historyTruncated === true,
          outputRequest: readOutputRequest(row.metadata),
          outputUnavailable: row.status != null && row.status !== "completed",
        },
      }
    })
}
