import type { GatewayActionDraft, PersistedActionDraft } from "./hooks/ai-action-drafts"

export type ActionDraftChatAction = {
  id: string
  type: "draft"
  label: string
  draft: {
    draftId: number
    reducerName: string
    summary: string
    paramsJson: Record<string, unknown>
    confidence: number
    warnings: string[]
    elevated: boolean
    status?: "pending" | "approved" | "rejected" | "failed"
    executionError?: string | null
    executionRecordId?: number | string | null
    executionRecordHref?: string
    companyId?: number
  }
}

/** Only an explicit order command can opt into a governed draft. */
export function requestedOrderReducer(text: string) {
  const match = /^@create\s+(sales?|purchase)\s+order\b/i.exec(text.trim())
  if (!match) return undefined
  return match[1]?.toLowerCase() === "purchase" ? "create_purchase_order" : "create_sale_order"
}

export function looksLikeActionDraftRequest(text: string): boolean {
  return requestedOrderReducer(text) != null
}

export function persistedDraftsToChatActions(
  persisted: PersistedActionDraft[],
  companyId?: number,
): ActionDraftChatAction[] {
  return persisted.map(({ gateway, draftId }) => ({
    id: `draft-${draftId}`,
    type: "draft" as const,
    label: gateway.summary,
    draft: gatewayDraftToPayload(gateway, draftId, companyId),
  }))
}

export function gatewayDraftToPayload(
  gateway: GatewayActionDraft,
  draftId: number,
  companyId?: number,
): ActionDraftChatAction["draft"] {
  return {
    draftId,
    reducerName: gateway.reducerName,
    summary: gateway.summary,
    paramsJson: gateway.paramsJson,
    confidence: gateway.confidence,
    warnings: gateway.warnings,
    elevated: gateway.elevated,
    status: "pending",
    companyId,
  }
}

/** Restore draft cards from persisted assistant message metadata. */
export function parseStoredChatActions(metadata?: string | null): ActionDraftChatAction[] | undefined {
  if (!metadata?.trim()) return undefined
  try {
    const parsed = JSON.parse(metadata) as { actions?: ActionDraftChatAction[] }
    if (!Array.isArray(parsed.actions) || parsed.actions.length === 0) return undefined
    return parsed.actions.filter(
      (action) => action?.type === "draft" && action.draft?.draftId != null,
    )
  } catch {
    return undefined
  }
}

export function parseStoredChatRunId(metadata?: string | null): number | undefined {
  if (!metadata?.trim()) return undefined
  try {
    const parsed = JSON.parse(metadata) as { runId?: unknown }
    return typeof parsed.runId === "number" && Number.isSafeInteger(parsed.runId) && parsed.runId > 0
      ? parsed.runId
      : undefined
  } catch {
    return undefined
  }
}

export function chatActionsToMetadata(
  actions: ActionDraftChatAction[],
  runId?: number,
): string {
  return JSON.stringify({
    ...(actions.length > 0 ? { actions } : {}),
    ...(runId != null && Number.isSafeInteger(runId) && runId > 0 ? { runId } : {}),
  })
}
