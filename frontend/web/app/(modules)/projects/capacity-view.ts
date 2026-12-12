import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"

interface CapacityRow {
  periodStart?: unknown
  periodEnd?: unknown
  period_start?: unknown
  period_end?: unknown
}

function utcDate(value: unknown): string | null {
  const numeric = typeof value === "number" || typeof value === "bigint" ||
    (typeof value === "string" && /^-?\d+$/.test(value))
  const micros = stbTimestampMicros(numeric ? { microsSinceUnixEpoch: value } : value)
  if (micros == null) return null
  const ms = micros / 1000n - (micros % 1000n < 0n ? 1n : 0n)
  const date = new Date(Number(ms))
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null
}

/** Preserve inclusive dates even when the last microsecond rounds into tomorrow locally. */
export function capacityPeriod(row: CapacityRow): string {
  const start = utcDate(row.periodStart ?? row.period_start)
  const end = utcDate(row.periodEnd ?? row.period_end)
  return start && end ? (start === end ? start : `${start} – ${end}`) : "—"
}
