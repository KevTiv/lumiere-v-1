import { parseRecordId } from "@lumiere/erp-shared/u64"
import { apiFetch } from "./api-fetch"

type SearchResult = { status: "match"; id: string } | { status: "ambiguous" } | { status: "empty" }

/** Rust can serialize u64 IDs as numbers. A rounded ID must never become a destination. */
export async function readCommandResponse(response: Response): Promise<unknown> {
  return JSON.parse(await response.text(), (key, value, context?: { source?: string }) => {
    if (typeof value !== "number" || Number.isSafeInteger(value) || !/^(?:id|.*Id|.*_id)$/.test(key)) return value
    if (!parseRecordId(context?.source)) throw new Error("Unverifiable record ID")
    return context?.source
  })
}

/** Resolve a reference with the server's scoped, bounded search. Ambiguous labels never pick a row. */
export async function searchAuthoritativeRecord(
  resource: "proposals" | "sale-orders",
  companyId: number,
  reference: { recordId: string } | { label: string },
  signal: AbortSignal,
  fetcher = apiFetch,
): Promise<SearchResult> {
  if (!parseRecordId(companyId)) return { status: "empty" }
  const params = new URLSearchParams({ companyId: String(companyId) })
  if ("recordId" in reference) {
    if (!parseRecordId(reference.recordId)) return { status: "empty" }
    params.set("recordId", reference.recordId)
  } else {
    const label = reference.label.trim()
    if (!label || new TextEncoder().encode(label).length > 160) return { status: "empty" }
    params.set("label", label)
  }
  const response = await fetcher(`/api/authoritative-search/${resource}?${params}`, { cache: "no-store", signal })
  if ([400, 403, 404].includes(response.status)) return { status: "empty" }
  if (!response.ok) throw new Error("Record search unavailable")

  const result = await readCommandResponse(response)
  if (result && typeof result === "object" && "status" in result) {
    if (result.status === "empty" || result.status === "ambiguous") return { status: result.status }
    if (result.status === "match" && "id" in result) {
      const id = parseRecordId(result.id)?.toString()
      if (id && (!("recordId" in reference) || id === reference.recordId)) return { status: "match", id }
    }
  }
  throw new Error("Unverified record search response")
}
