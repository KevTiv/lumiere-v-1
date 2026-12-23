import {
  asSpan, planBlocks, providerNames, sameRange, suggestMergeSpan, timeRange, type Change, type Provider, type Snapshot, type Span, type SyncStep as PlannedStep,
} from "../../../lib/calendar-plan"
export { asSpan, providerNames, suggestMergeSpan, syncWindow, type Binding, type Provider, type Snapshot, type Span } from "../../../lib/calendar-plan"
import { zonedCalendarDayStart } from "@lumiere/erp-shared/calendar-timezone"
import { identityKey } from "../crm/my-activities"
import { blockActivityId, busyRanges, overlapsBusyTime } from "./activity-block"
import { eventDate, eventMicros, eventStateTag, eventText, type CalendarEventCells } from "./calendar-event"

export type SyncStep = Omit<PlannedStep, "action"> & {
  action: PlannedStep["action"] | "merge"
  merged?: Span
  activityId?: string
}
export type SyncScope = { actor: string; organizationId: string; companyId: string }
export type SyncStatus = {
  connected: boolean
  provider: Provider | null
  enabled: boolean
  backgroundAvailable?: boolean
  background?: boolean
  lastRun?: string | null
  outcome?: "ok" | "review" | "error" | null
}
export type SyncPreference = "enable" | "disable" | "backgroundon" | "backgroundoff"
type Action =
  | { action: "status" }
  | { action: SyncPreference; provider: Provider }
  | ({ action: "pull" | "busy"; provider: Provider } & Span)
  | { action: Change; provider: Provider; localId: string; version: string | null }

export function calendarSyncScope(orgId: bigint, companyId: number | null | undefined, identity?: string | null): SyncScope | null {
  const actor = identityKey(identity)
  if (!companyId || companyId < 1 || !Number.isSafeInteger(companyId) || !/^[0-9a-f]{64}$/.test(actor)) return null
  return { organizationId: String(orgId), companyId: String(companyId), actor }
}

async function request<T>(scope: SyncScope, body: Action, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/calendar/sync", {
    method: "POST", cache: "no-store", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...scope, ...body }),
  })
  if (!response.ok) throw new Error("Cannot verify calendar sync")
  return response.json()
}

export async function syncStatus(scope: SyncScope, signal?: AbortSignal, change?: { action: SyncPreference; provider: Provider }) {
  const status = await request<SyncStatus>(scope, change ?? { action: "status" }, signal)
  if (typeof status.enabled !== "boolean" || typeof status.connected !== "boolean"
    || (status.connected && !Object.hasOwn(providerNames, status.provider ?? ""))
    || (status.enabled && !status.connected)
    || (status.backgroundAvailable !== undefined && typeof status.backgroundAvailable !== "boolean")
    || (status.background !== undefined && typeof status.background !== "boolean")
    || (status.background && !status.enabled)
    || (status.lastRun != null && (typeof status.lastRun !== "string" || !Number.isFinite(Date.parse(status.lastRun))))
    || (status.outcome != null && !["ok", "review", "error"].includes(status.outcome))) throw new Error("Invalid calendar status")
  // A legacy or stale response cannot confirm a change in delegated access.
  if (change && (change.provider !== status.provider
    || (change.action === "enable" && !status.enabled)
    || (change.action === "disable" && status.enabled)
    || (change.action === "backgroundon" && status.background !== true)
    || (change.action === "backgroundoff" && status.background !== false))) throw new Error("Calendar preference unconfirmed")
  return status
}

export async function plannerAvailability(scope: SyncScope, day: string, timeZone: string, signal?: AbortSignal) {
  const { enabled, provider } = await syncStatus(scope, signal)
  if (!enabled || !provider) return { provider: null, busy: [] }
  const start = zonedCalendarDayStart(day, timeZone)
  if (!start) throw new Error("Invalid day")
  // Include overnight blocks and daylight-saving transitions.
  const range = asSpan({ start, stop: new Date(start.getTime() + 50 * 3600_000) })
  const result = await request<Pick<Snapshot, "provider" | "busy">>(scope, { action: "busy", provider, ...range }, signal)
  if (result.provider !== provider) throw new Error("Calendar configuration changed")
  return { provider, busy: result.busy.map(timeRange) }
}

export async function pullCalendar(scope: SyncScope, provider: Provider, window: Span, signal: AbortSignal) {
  const result = await request<Snapshot>(scope, { action: "pull", provider, ...window }, signal)
  if (result.provider !== provider) throw new Error("Calendar configuration changed")
  return result
}

function localBlock(row: CalendarEventCells, actor: string) {
  if (!blockActivityId(row) || identityKey(row.userId ?? row.user_id) !== actor || row.privacy !== "private"
    || eventText(row.showAs ?? row.show_as) !== "busy" || row.allday !== false || row.recurrency !== false) return
  const state = eventStateTag(row)
  if (state === "cancelled") return null
  const start = eventDate(row.start)
  const stop = eventDate(row.stop)
  if (state === "confirmed" && start && stop && start < stop && eventMicros(row.start) % 1_000_000 === 0 && eventMicros(row.stop) % 1_000_000 === 0) {
    return asSpan({ start, stop })
  }
}

export function planCalendarSync(rows: readonly CalendarEventCells[], actor: string, snapshot: Snapshot, window: Span): SyncStep[] {
  const locals = new Map<string, Span | null | undefined>()
  const activityIds = new Map<string, string | undefined>()
  for (const row of rows) {
    const id = String(row.id)
    // An ambiguous local projection must never become a write target.
    locals.set(id, locals.has(id) ? undefined : localBlock(row, actor))
    activityIds.set(id, blockActivityId(row))
  }
  return planBlocks(locals, snapshot, window, (localId, range) => {
    const busy = busyRanges(rows, actor, localId)
    return busy !== null && !overlapsBusyTime(range, busy)
  }).map(step => step.action === "receive" || step.reason === "both"
    ? { ...step, activityId: activityIds.get(step.localId) }
    : step)
}

export type Resolution = { step: SyncStep; use: "local" | "remote" | "merge"; merged?: Span }

export function resolveConflict(steps: SyncStep[], choice: Resolution): SyncStep {
  const original = choice.step
  const match = steps.find(row => row.localId === original.localId && row.activityId === original.activityId && row.version === original.version
    && row.reason === "both" && sameRange(row.local, original.local) && sameRange(row.remote, original.remote))
  if (!match) throw new Error("Calendar changed since review")
  if (choice.use === "remote" && match.local) return { ...match, action: "receive" }
  if (choice.use === "local" && match.remote) return { ...match, action: match.local ? "push" : "remove" }
  if (choice.use === "merge" && match.local && match.remote) {
    const merged = suggestMergeSpan(match.local, match.remote)
    if (!merged || (choice.merged && !sameRange(choice.merged, merged))) throw new Error("Calendar changed since review")
    timeRange(merged)
    return { ...match, action: "merge", merged }
  }
  throw new Error("Cannot recreate cancelled time")
}

type LocalUpdate = (input: { eventId: string; params: { description: string; start?: { microsSinceUnixEpoch: bigint }; stop?: { microsSinceUnixEpoch: bigint }; state?: "cancelled" } }) => Promise<void>

export async function applySyncStep(scope: SyncScope, provider: Provider, step: SyncStep, signal: AbortSignal, update: LocalUpdate) {
  signal.throwIfAborted()
  const { localId, version, remote } = step
  if (step.action === "conflict") throw new Error("Review required")
  if (step.action === "receive" || step.action === "merge") {
    if (!step.activityId || !step.local) throw new Error("Missing activity block")
    // The ERP consumes this precondition without changing the saved reference.
    // A worker or another tab may have moved the block since the last read.
    const micros = (value: string) => BigInt(Date.parse(value)) * 1000n
    const description = `lumiere:activity-block:v1:${step.activityId}:if-confirmed:${micros(step.local.start)}:${micros(step.local.stop)}`
    const timestamp = (value: string) => ({ microsSinceUnixEpoch: micros(value) })
    const targetSpan = step.action === "merge" ? step.merged : remote
    if (step.action === "merge" && !targetSpan) throw new Error("Missing merged span")
    await update({ eventId: localId, params: targetSpan
      ? { description, start: timestamp(targetSpan.start), stop: timestamp(targetSpan.stop) }
      : { description, state: "cancelled" } })
    signal.throwIfAborted()
  }
  // The server re-reads both sides before advancing the baseline. Pushes send
  // only the verified local ID and remote version, never client-supplied event contents.
  const result = await request<{ ok: boolean }>(scope, {
    action: step.action === "receive" ? "accept" : step.action === "merge" ? "push" : step.action,
    provider, localId, version,
  }, signal)
  if (result.ok !== true) throw new Error("Calendar write unconfirmed")
}

export type OAuthStartResult = {
  provider: "google" | "microsoft"
  authorizationUrl: string
  state: string
  expiresAt: string
}

export type ConnectorActionResult = {
  connected?: boolean
  disconnected?: boolean
  provider: Provider
  status?: "active" | "revoked"
  connectionKey?: string
}

async function connectorRequest<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/calendar/connectors", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error("Calendar connector request failed")
  return response.json()
}

export function startOAuthConnector(
  scope: SyncScope,
  provider: "google" | "microsoft",
  redirectUri: string,
  signal?: AbortSignal,
): Promise<OAuthStartResult> {
  return connectorRequest<OAuthStartResult>(
    { ...scope, action: "oauth_start", provider, redirectUri },
    signal,
  )
}

export function connectIcloudCalendar(
  scope: SyncScope,
  input: { appleId: string; appPassword: string; calendarUrl?: string; timeZone?: string },
  signal?: AbortSignal,
): Promise<ConnectorActionResult> {
  return connectorRequest<ConnectorActionResult>(
    { ...scope, action: "icloud_connect", ...input },
    signal,
  )
}

export function disconnectCalendarConnector(
  scope: SyncScope,
  provider: Provider,
  reason = "user_disconnected",
  signal?: AbortSignal,
): Promise<ConnectorActionResult> {
  return connectorRequest<ConnectorActionResult>(
    { ...scope, action: "disconnect", provider, reason },
    signal,
  )
}
