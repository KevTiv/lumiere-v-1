import { parseStrictU64 } from "@lumiere/erp-shared/u64"

export function numeric(value: unknown): number | undefined {
  if (
    typeof value !== "number" &&
    typeof value !== "bigint" &&
    !(typeof value === "string" && value.trim() !== "")
  ) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Preserve order and multiplicity so each effect can check its own ownership rules. */
export function parseIdList(value: unknown): bigint[] | null {
  if (!Array.isArray(value)) return null
  const ids: bigint[] = []
  for (const item of value) {
    const id = parseStrictU64(item)
    if (id == null || id === 0n) return null
    ids.push(id)
  }
  return ids
}

export function workorderIds(value: unknown): string[] | null {
  const ids = parseIdList(value)
  if (!ids || new Set(ids).size !== ids.length) return null
  return ids.map(String)
}
