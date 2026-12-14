import type { QueryRow } from "@lumiere/api-client"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import type { AvailabilityScope } from "./use-availability-source"

const prefix = "count-request:rotation-v1:"

export interface RotationSettings {
  time: string
  zone: string
  remaining: number
  weekdays: boolean
}

export function validSettings({ time, zone, remaining }: RotationSettings) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !zone || zone.length > 64) return false
  if (!Number.isInteger(remaining) || remaining < 1 || remaining > 12) return false
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export function scheduledRequest(value?: string) {
  return value?.startsWith(prefix) ?? false
}

export function scheduleRequest(request: string, settings?: RotationSettings) {
  if (!settings) return "count-request:" + request
  const { time, zone, remaining, weekdays } = settings
  const [hour, minute] = time.split(":").map(Number)
  return prefix + JSON.stringify({ request, zone, hour, minute, remaining, weekdays })
}

export function scheduleFor(row: QueryRow, scope: AvailabilityScope) {
  if (
    getRowField(row, "countBy") !== "rotation" ||
    parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
    parseStrictU64(getRowField(row, "companyId")) !== scope.companyId ||
    !["draft", "in_progress", "validated", "posted"].includes(String(row.state))
  )
    return
  const id = parseStrictU64(row.id)
  const raw = unwrapEntityValue(row.metadata)
  if (!id || typeof raw !== "string" || !scheduledRequest(raw)) return
  try {
    const [request, receipt, extra] = raw.slice(prefix.length).split("\n")
    if (!request || !receipt || extra !== undefined) return
    const { zone, remaining, hour, minute, weekdays } = JSON.parse(request)
    const { due, paused, successor } = JSON.parse(receipt)
    if (
      successor !== null ||
      typeof paused !== "boolean" ||
      !Number.isSafeInteger(due) ||
      typeof weekdays !== "boolean" ||
      !Number.isInteger(hour) ||
      !Number.isInteger(minute) ||
      typeof zone !== "string" ||
      !validSettings({
        time: [hour, minute].map((n) => String(n).padStart(2, "0")).join(":"),
        zone,
        remaining,
        weekdays,
      }) ||
      (row.state === "posted" && remaining === 1)
    )
      return
    const time = new Intl.DateTimeFormat(undefined, {
      timeZone: zone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(due / 1000)
    return { id, paused, time, zone, remaining }
  } catch {
    return
  }
}
