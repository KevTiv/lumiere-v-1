import { parseStrictU64 } from "@lumiere/erp-shared/u64"

export type TimeRange = { start: Date; stop: Date }
export function overlapsBusyTime(range: TimeRange, busy: readonly TimeRange[]) {
  return busy.some(event => event.start < range.stop && range.start < event.stop)
}

export const providerNames = { google: "Google Calendar", microsoft: "Microsoft 365", icloud: "Apple iCloud" }
export type Provider = keyof typeof providerNames
export type Span = { start: string; stop: string }
export type Binding = {
  localId: string
  baseline: Span
  remote: Span | null
  version: string | null
  lastVersion: string
}
export type Snapshot = { provider: Provider; busy: Span[]; bindings: Binding[] }
export type Change = "accept" | "push" | "remove"

export function asSpan(range: TimeRange): Span {
  return { start: range.start.toISOString(), stop: range.stop.toISOString() }
}

export function timeRange(span: Span): TimeRange {
  const start = new Date(span.start)
  const stop = new Date(span.stop)
  if (typeof span.start !== "string" || typeof span.stop !== "string" || !(start < stop)) throw new Error("Invalid calendar range")
  return { start, stop }
}

export function syncWindow(now: Date) {
  const start = new Date(Math.floor(now.getTime() / 1000) * 1000)
  return asSpan({ start, stop: new Date(start.getTime() + 30 * 86400_000) })
}

export type SyncStep = {
  localId: string
  local: Span | null
  remote: Span | null
  version: string | null
  action: Change | "receive" | "conflict"
  reason?: "both" | "occupied" | "unavailable"
}

export function suggestMergeSpan(local: Span | null, remote: Span | null): Span | null {
  if (local && remote) {
    const startMs = Math.min(Date.parse(local.start), Date.parse(remote.start))
    const stopMs = Math.max(Date.parse(local.stop), Date.parse(remote.stop))
    if (Number.isFinite(startMs) && Number.isFinite(stopMs) && stopMs > startMs && stopMs - startMs <= 24 * 3600_000) {
      return { start: new Date(startMs).toISOString(), stop: new Date(stopMs).toISOString() }
    }
    return local
  }
  return local ?? remote
}

export function sameRange(a: Span | null, b: Span | null) {
  if (a === null || b === null) return a === b
  return Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.stop) === Date.parse(b.stop)
}

// Only the route's verified bindings can initiate provider-to-ERP changes.
// Never infer a deletion from a missing local row, as access may have changed.
export function planBlocks(
  locals: ReadonlyMap<string, Span | null | undefined>,
  snapshot: Snapshot,
  window: Span,
  available: (id: string, range: TimeRange) => boolean,
): SyncStep[] {
  const bound = new Set<string>()
  const busy = snapshot.busy.map(timeRange)
  const horizon = timeRange(window)
  const steps: SyncStep[] = []
  for (const { localId, baseline, remote, lastVersion, version } of snapshot.bindings) {
    if (!parseStrictU64(localId) || bound.has(localId) || !lastVersion
      || (remote === null ? version !== null : !version)) throw new Error("Invalid binding")
    bound.add(localId)
    timeRange(baseline)
    if (remote !== null) timeRange(remote)
    const local = locals.get(localId)
    const step = { localId, local: local ?? null, remote, version }
    if (local === undefined) {
      steps.push({ ...step, action: "conflict", reason: "unavailable" })
    } else if (sameRange(local, remote)) {
      if (!sameRange(local, baseline) || version !== lastVersion) steps.push({ ...step, action: "accept" })
    } else if (sameRange(local, baseline)) {
      if (remote && !available(localId, timeRange(remote))) {
        steps.push({ ...step, action: "conflict", reason: "occupied" })
      } else {
        steps.push({ ...step, action: "receive" })
      }
    } else if (!sameRange(remote, baseline) || version !== lastVersion) {
      steps.push({ ...step, action: "conflict", reason: "both" })
    } else if (!local) {
      steps.push({ ...step, action: "remove" })
    } else if (overlapsBusyTime(timeRange(local), busy)) {
      steps.push({ ...step, action: "conflict", reason: "occupied" })
    } else {
      steps.push({ ...step, action: "push" })
    }
  }
  for (const [localId, local] of locals) {
    if (bound.has(localId) || !parseStrictU64(localId)) continue
    if (!local) continue
    const range = timeRange(local)
    if (range.start < horizon.start || range.stop > horizon.stop) continue
    const step = { localId, local, remote: null, version: null }
    steps.push(overlapsBusyTime(range, busy)
      ? { ...step, action: "conflict", reason: "occupied" }
      : { ...step, action: "push" })
  }
  return steps
}
