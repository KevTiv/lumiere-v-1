import { createHash } from "node:crypto"

export type CalendarProvider = "google" | "microsoft" | "icloud"
export type CalendarCredentials = {
  provider: "google" | "microsoft"
  clientId: string
  clientSecret: string
  refreshToken: string
  calendarId?: string
  tenantId?: string
} | {
  provider: "icloud"
  username: string
  appPassword: string
  calendarUrl: string
  timeZone?: string
}

export type BusyRange = { start: string; stop: string }
export type ManagedBlock = BusyRange & { id: string; version: string }
export type CalendarAdapter = {
  busy(range: BusyRange): Promise<BusyRange[]>
  create(key: string, range: BusyRange): Promise<ManagedBlock>
  get(key: string, id: string): Promise<ManagedBlock | null>
  move(key: string, id: string, version: string, range: BusyRange): Promise<ManagedBlock>
  remove(key: string, id: string, version: string): Promise<void>
}

export class CalendarProviderError extends Error {
  constructor(public readonly code: "invalid" | "unauthorized" | "conflict" | "unavailable") {
    super(code)
    this.name = "CalendarProviderError"
  }
}

export function requireProvider(condition: unknown, code: CalendarProviderError["code"] = "unavailable"): asserts condition {
  if (!condition) throw new CalendarProviderError(code)
}

export function marker(key: string) {
  requireProvider(typeof key === "string" && key.trim() && key.length <= 1024, "invalid")
  return createHash("sha256").update("lumiere:calendar:v1:" + key).digest("hex")
}

export function rangeUtc(range: BusyRange, managed = false): BusyRange {
  const convert = (value: string) => {
    requireProvider(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(value), "invalid")
    const date = new Date(value)
    requireProvider(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19), "invalid")
    requireProvider(!managed || !value.includes(".") || /\.0+Z$/.test(value), "invalid")
    return date.toISOString()
  }
  const start = convert(range?.start)
  const stop = convert(range?.stop)
  requireProvider(stop > start && Date.parse(stop) - Date.parse(start) <= 31 * 86400000, "invalid")
  return { start, stop }
}

export function clipBusy(events: BusyRange[], window: BusyRange) {
  requireProvider(events.length <= 10000)
  const intervals = events.map(({ start, stop }) => {
    const from = new Date(start)
    const to = new Date(stop)
    requireProvider(Number.isFinite(from.getTime()) && Number.isFinite(to.getTime()) && to >= from)
    return {
      start: from.toISOString() < window.start ? window.start : from.toISOString(),
      stop: to.toISOString() > window.stop ? window.stop : to.toISOString(),
    }
  }).filter(event => event.start < event.stop).sort((a, b) => a.start.localeCompare(b.start))
  const merged: BusyRange[] = []
  for (const range of intervals) {
    const previous = merged.at(-1)
    if (!previous || previous.stop < range.start) merged.push(range)
    else if (range.stop > previous.stop) previous.stop = range.stop
  }
  return merged
}

export function versionTag(value: unknown): string {
  // Permit Graph's weak change keys but never wildcard or list preconditions.
  requireProvider(typeof value === "string" && /^(?:W\/)?"[\x21\x23-\x7e]{1,1024}"$/.test(value))
  return value
}

export async function request(transport: typeof fetch, url: string, init: RequestInit, allowed: number[] = []) {
  const response = await transport(url, {
    ...init, redirect: "error", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(12000),
  })
  if (!response.ok || response.redirected) {
    await response.body?.cancel()
    requireProvider(!response.redirected && (response.status < 300 || response.status >= 400))
    if (allowed.includes(response.status)) return response
    if ([401, 403].includes(response.status)) throw new CalendarProviderError("unauthorized")
    if ([404, 409, 410, 412].includes(response.status)) throw new CalendarProviderError("conflict")
    throw new CalendarProviderError("unavailable")
  }
  return response
}

export async function readBody(response: Response, maxSize = 1024 * 1024) {
  const reader = response.body?.getReader()
  requireProvider(reader)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0
  let text = ""
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      size += chunk.value.length
      requireProvider(size <= maxSize)
      text += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}
