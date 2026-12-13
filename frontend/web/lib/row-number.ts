/** Legacy numeric projections skip empty aliases. Malformed populated values still produce NaN. */
export function rowNumber(row: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = row[key]
    if (value != null && value !== "") return Number(value)
  }
  return 0
}
