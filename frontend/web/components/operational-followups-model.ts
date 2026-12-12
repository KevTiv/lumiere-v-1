import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { entityScalarText, unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import { moduleHistoryTimestampMs } from "@lumiere/ui/lib/module-history-filter"

export interface CompanyScope {
  organizationId: bigint
  companyId: bigint
}

/** Retain exact company records only. Ambiguous IDs cannot be used for follow-up links. */
export function scopedById<T extends RowValueMap>(rows: readonly T[], scope: CompanyScope) {
  const valid = new Map<string, T>()
  const duplicates = new Set<string>()
  if (scope.organizationId <= 0n || scope.companyId <= 0n) return valid
  for (const row of rows) {
    if (
      parseStrictU64(getRowField(row, "organizationId")) !== scope.organizationId ||
      parseStrictU64(getRowField(row, "companyId")) !== scope.companyId
    )
      continue
    const id = parseStrictU64(row.id)
    if (!id) continue
    const key = String(id)
    if (valid.has(key)) duplicates.add(key)
    valid.set(key, row)
  }
  for (const key of duplicates) valid.delete(key)
  return valid
}

export function operationalInstant(value: unknown): number | null {
  const raw = unwrapEntityValue(value)
  const ms = moduleHistoryTimestampMs(raw, "UTC", "microseconds")
  return ms != null && ms > 0 ? ms : null
}

export function operationalDay(value: unknown): string | null {
  const ms = operationalInstant(value)
  return ms == null ? null : new Date(ms).toISOString().slice(0, 10)
}

export function plusDays(day: string, days: number) {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function labelFor(row: RowValueMap, key: string, id: string) {
  return entityScalarText(getRowField(row, key)) ?? "#" + id
}
