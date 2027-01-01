/** Typed projection of organization audit rows, shared by Settings and the record audit tab. */

import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { timestampToIso } from "@lumiere/erp-shared/timestamp-values"
import { identityToHex } from "./identity-label"

/** The audit read returns only this many of the newest rows. */
export const AUDIT_LOG_ROW_LIMIT = 500

export type ActivityKind = "create" | "update" | "delete" | "session" | "other"

/** Columns arrive in camelCase from the SDK and in snake_case from older HTTP reads. */
export interface AuditWireRow {
  id?: unknown
  action?: unknown
  timestamp?: unknown
  metadata?: unknown
  tableName?: unknown
  table_name?: unknown
  recordId?: unknown
  record_id?: unknown
  changedFields?: unknown
  changed_fields?: unknown
  oldValues?: unknown
  old_values?: unknown
  newValues?: unknown
  new_values?: unknown
  userIdentity?: unknown
  user_identity?: unknown
  sessionId?: unknown
  session_id?: unknown
  ipAddress?: unknown
  ip_address?: unknown
  userAgent?: unknown
  user_agent?: unknown
}

/** `undefined` means the field was absent on that side; `null` means it was empty. */
export interface AuditChange {
  field: string
  before: string | null | undefined
  after: string | null | undefined
}

export interface AuditEvent {
  id: string
  kind: ActivityKind
  action: string
  tableName: string
  recordId: string
  /** Lowercase hex without a prefix, or an empty string when the row has no actor. */
  actor: string
  occurredAt: Date | null
  changedFields: string[]
  changes: AuditChange[]
  /** Set only when a captured value is not a JSON object and cannot be compared by field. */
  rawBefore: string | null
  rawAfter: string | null
  sessionId: string
  ipAddress: string
  userAgent: string
}

const KIND_BY_VERB: ReadonlyMap<string, ActivityKind> = new Map([
  ...["create", "add", "insert", "import", "receive", "restore"].map((verb) => [verb, "create"] as const),
  ...["update", "write", "edit", "set", "approve", "confirm", "post", "submit", "validate"].map((verb) => [verb, "update"] as const),
  ...["delete", "remove", "archive", "cancel", "reject", "revoke"].map((verb) => [verb, "delete"] as const),
  ...["login", "logout"].map((verb) => [verb, "session"] as const),
])

/** Accepts both audit actions (`UPDATE`) and history operations (`update_product`). */
export function activityKind(action: string): ActivityKind {
  return KIND_BY_VERB.get(action.trim().toLowerCase().split(/[^a-z]/, 1)[0] ?? "") ?? "other"
}

/** Tables that decide who can sign in and what they can do. */
const ACCESS_TABLES = new Set([
  "role", "org_permission", "field_permission", "user_role_assignment", "user_organization",
  "user_invite", "user_credential", "user_session", "casbin_rule",
])

export function isAccessChange(event: Pick<AuditEvent, "tableName">): boolean {
  return ACCESS_TABLES.has(event.tableName.toLowerCase())
}

function text(value: unknown): string {
  const inner = unwrapSome(value)
  return inner == null || typeof inner === "object" ? "" : String(inner)
}

/** JSON.parse rounds large record IDs and decimals; keep their recorded digits. */
function exactNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  return typeof value === "number" && context?.source && String(value) !== context.source ? context.source : value
}

type Captured = { fields: Map<string, string | null>; raw: null } | { fields: null; raw: string | null }

function captured(value: unknown): Captured {
  const raw = text(value).trim()
  if (!raw) return { fields: null, raw: null }
  try {
    const parsed: unknown = JSON.parse(raw, exactNumber)
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        raw: null,
        fields: new Map(Object.entries(parsed).map(([field, entry]) => [
          field,
          entry == null ? null : typeof entry === "string" ? entry : JSON.stringify(entry),
        ])),
      }
    }
  } catch { /* Older writers stored plain text. */ }
  return { fields: null, raw }
}

export function auditEvent(row: AuditWireRow): AuditEvent {
  const action = text(row.action)
  const before = captured(row.oldValues ?? row.old_values)
  const after = captured(row.newValues ?? row.new_values)
  const fields = new Set([...(before.fields?.keys() ?? []), ...(after.fields?.keys() ?? [])])
  const names = unwrapSome(row.changedFields ?? row.changed_fields)
  const iso = timestampToIso(row.timestamp)
  const time = Date.parse(iso)
  return {
    id: text(row.id),
    kind: activityKind(action),
    action,
    tableName: text(row.tableName ?? row.table_name),
    recordId: text(row.recordId ?? row.record_id),
    actor: identityToHex(row.userIdentity ?? row.user_identity).replace(/^0x/, ""),
    // The decoder falls back to the epoch, which is never a real audit time.
    occurredAt: time > 0 ? new Date(time) : null,
    changedFields: Array.isArray(names) ? names.map(String) : [],
    changes: [...fields].flatMap((field) => {
      const change = { field, before: before.fields?.get(field), after: after.fields?.get(field) }
      return change.before === change.after ? [] : [change]
    }),
    rawBefore: before.raw,
    rawAfter: after.raw,
    sessionId: text(row.sessionId ?? row.session_id),
    ipAddress: text(row.ipAddress ?? row.ip_address),
    userAgent: text(row.userAgent ?? row.user_agent),
  }
}

/** Fields to name in a one-line summary, preferring what the writer declared. */
export function auditFieldNames(event: AuditEvent): string[] {
  return event.changedFields.length > 0 ? event.changedFields : event.changes.map(({ field }) => field)
}

/** Calendar day in the viewer's time zone. */
export function dayKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

export function countByDay(dates: Iterable<Date | null>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const date of dates) {
    if (!date) continue
    const key = dayKey(date)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export interface TimeBucket { start: Date; end: Date; count: number }

/** Equal buckets over [start, end). Dates outside the window are ignored. */
export function timeBuckets(dates: Iterable<Date | null>, start: Date, end: Date, size: number): TimeBucket[] {
  const step = (end.getTime() - start.getTime()) / size
  const buckets = Array.from({ length: size }, (_, index) => ({
    start: new Date(start.getTime() + index * step),
    end: new Date(start.getTime() + (index + 1) * step),
    count: 0,
  }))
  for (const date of dates) {
    const bucket = date && buckets[Math.floor((date.getTime() - start.getTime()) / step)]
    if (bucket) bucket.count++
  }
  return buckets
}
