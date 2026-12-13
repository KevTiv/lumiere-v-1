import type { RowValueMap } from "@lumiere/erp-shared/row-values"

/** Legacy numeric projections skip empty aliases. Malformed populated values still produce NaN. */
export function rowNumber(row: RowValueMap, ...keys: string[]): number {
  for (const key of keys) {
    const value = row[key]
    if (value != null && value !== "") return Number(value)
  }
  return 0
}
