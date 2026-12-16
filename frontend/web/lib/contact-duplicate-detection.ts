import {
  activeContactInScope,
  contactIdentityKeys,
  contactMatchFields,
  rowEmail,
  rowId,
  type ContactScope,
} from "@lumiere/erp-shared/contact-matching"
import { parseRecordId } from "@lumiere/erp-shared/u64"

export type ContactDuplicatePair = {
  contactIdA: string
  contactIdB: string
  matchReason: string
  contactA: Record<string, unknown>
  contactB: Record<string, unknown>
}

type QueryRow = Record<string, unknown>

/** Compare only records sharing a key. An email match takes priority over name + phone. */
export function detectContactDuplicatePairs(
  contacts: QueryRow[],
  scope: ContactScope,
): ContactDuplicatePair[] {
  const buckets = new Map<string, Map<bigint, QueryRow>>()
  const seen = new Set<string>()
  const pairs: ContactDuplicatePair[] = []

  for (const row of contacts) {
    if (!activeContactInScope(row, scope)) continue
    const id = parseRecordId(row.id)
    if (!id) continue
    for (const { key, reason } of contactIdentityKeys(contactMatchFields(row))) {
      const bucket = buckets.get(key) ?? new Map<bigint, QueryRow>()
      for (const [otherId, other] of bucket) {
        if (otherId === id) continue
        const [contactIdA, contactIdB] = id < otherId ? [id, otherId] : [otherId, id]
        const pairKey = contactIdA + ":" + contactIdB
        if (seen.has(pairKey)) continue
        seen.add(pairKey)
        pairs.push({
          contactIdA: String(contactIdA),
          contactIdB: String(contactIdB),
          matchReason: reason === "email" ? "email" : "name + phone",
          contactA: id < otherId ? row : other,
          contactB: id < otherId ? other : row,
        })
      }
      bucket.set(id, row)
      buckets.set(key, bucket)
    }
  }
  return pairs
}

export function contactRowLabel(row: QueryRow): string {
  const name = String(row.displayName ?? row.display_name ?? row.name ?? "").trim()
  const email = rowEmail(row)
  if (name && email) return `${name} (${email})`
  return name || email || `Contact #${rowId(row)}`
}
