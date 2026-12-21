import { HttpResponseError } from "@lumiere/api-client/response-error"
import type { AiChatSessionRow } from "@lumiere/query-hooks/hooks/ai-memory"
import { WITHHELD_VERIFICATION_OUTCOMES, isWithheldAnswerNotice } from "@lumiere/erp-shared/ai-withheld-notice"

export type AssistantHistoryResult = "saved" | "failed" | "scope-changed"

function assistantSessionStorageKey(scope: string) {
  return `lumiere:erp-ai-chat-session-key:v2:${scope}`
}

export function rememberAssistantSession(storage: Pick<Storage, "setItem">, scope: string, sessionKey: string) {
  storage.setItem(assistantSessionStorageKey(scope), sessionKey)
}

/** Never assign an old browser-wide conversation key to a different actor or company. */
export function assistantHistoryScope(identity: string | null, organizationId: number | undefined, companyId: number | null): string | null {
  if (!identity || !Number.isSafeInteger(organizationId) || !organizationId || organizationId < 1
    || !Number.isSafeInteger(companyId) || !companyId || companyId < 1) return null
  return [identity, organizationId, companyId].map((part) => encodeURIComponent(String(part))).join(":")
}

export function scopedAssistantSession(storage: Pick<Storage, "getItem" | "setItem">, scope: string, createKey: () => string): string {
  const existing = storage.getItem(assistantSessionStorageKey(scope))
  if (existing && /^[a-zA-Z0-9_-]{1,150}$/.test(existing)) return existing
  const next = createKey()
  rememberAssistantSession(storage, scope, next)
  return next
}

/** The same words can belong to different runs. A conflicting receipt is
 * neither an acknowledgement nor permission to append another copy. */
export function hasSavedChatMessage(rows: HistoryRow[], role: "user" | "assistant", content: string, metadata: string | null) {
  const row = rows.find(row => row.role === role)
  if (!row) return false
  if (row.content !== content || row.metadata !== metadata) throw new Error("Chat receipt does not match the turn")
  return true
}

/** A history failure must not discard the answer or replay a partially saved exchange. */
export async function saveAssistantHistory({ ensureSession, appendUser, appendAssistant, isCurrent, saved }: {
  ensureSession: () => Promise<void>
  appendUser: () => Promise<void>
  appendAssistant: () => Promise<void>
  isCurrent: () => boolean
  saved?: (role: "user" | "assistant") => Promise<boolean>
}): Promise<AssistantHistoryResult> {
  try {
    if (!isCurrent()) return "scope-changed"
    await ensureSession()
    for (const [role, append] of [["user", appendUser], ["assistant", appendAssistant]] as const) {
      if (!isCurrent()) return "scope-changed"
      try {
        await append()
      } catch (error) {
        // Only a lost acknowledgement is ambiguous. The database enforces
        // identical content per actor, company, session, turn and role.
        if (!saved || !isCurrent() || !(error instanceof TypeError ||
          (error instanceof HttpResponseError && (error.status === 408 || error.status >= 500)))) throw error
        if (!await saved(role) && isCurrent()) await append()
      }
    }
    return isCurrent() ? "saved" : "scope-changed"
  } catch {
    return isCurrent() ? "failed" : "scope-changed"
  }
}

type HistoryRow = { role?: string; content?: unknown; status?: string; metadata?: string | null }

/**
 * Answers withheld by the gate before #442 were saved as completed. History is
 * append-only, so a withheld notice or a saved blocked/requires_review verdict
 * reads as failed. Mirrors `reclassify_withheld_message` in stdb-client.
 */
export function reclassifyWithheldHistoryRow<T extends HistoryRow>(row: T): T {
  if (row.role !== undefined && row.role !== "assistant") return row
  if (row.status === "failed") return row
  let blocked = false
  if (typeof row.metadata === "string") {
    try {
      const metadata = JSON.parse(row.metadata) as Record<string, { outcome?: unknown } | null> | null
      blocked = ["answerVerification", "verification"].some(key => {
        const outcome = metadata?.[key]?.outcome
        return (WITHHELD_VERIFICATION_OUTCOMES as readonly unknown[]).includes(outcome)
      })
    } catch { /* Unreadable metadata cannot establish a withheld verdict. */ }
  }
  return blocked || isWithheldAnswerNotice(row.content) ? { ...row, status: "failed" } : row
}

export const MAX_ASSISTANT_PINS = 20

export function assistantPinKey(scope: string) {
  return `lumiere:erp-ai-pins:v1:${scope}`
}

export function readAssistantPins(value: string | null): string[] {
  return [...new Set(value?.split(",").filter(key => /^[a-zA-Z0-9_-]{1,150}$/.test(key)))].slice(0, MAX_ASSISTANT_PINS)
}

export function assistantSessionDate(row: AiChatSessionRow, byCreation: boolean): Date | undefined {
  const created = row.createDate ?? row.create_date
  const raw: unknown = byCreation ? created : Number(row.lastMessageMicros) || row.writeDate || row.write_date || created
  const micros = typeof raw === "object" && raw && "microsSinceUnixEpoch" in raw ? raw.microsSinceUnixEpoch : raw
  if (micros == null || micros === "") return
  const value = Number(micros)
  const date = Number.isFinite(value)
    ? new Date(value > 10_000_000_000_000 ? value / 1000 : value)
    : new Date(String(micros))
  return Number.isNaN(date.getTime()) ? undefined : date
}
