import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"

/** These are projection values for snapshot comparisons, never mutation targets. */
export const optionalId = (row: RowValueMap, camel: string, snake: string): string | undefined => {
  const value = firstNonNullKey(row, camel, snake)
  return value == null ? undefined : String(value)
}

export const requiredId = (row: RowValueMap, camel: string, snake: string): string =>
  optionalId(row, camel, snake) ?? ""

export const numberValue = (
  row: RowValueMap,
  camel: string,
  snake: string,
): number => {
  const value = firstNonNullKey(row, camel, snake)
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}
