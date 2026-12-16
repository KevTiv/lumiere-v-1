import { farmBatchPath, farmRecordId } from "./farm-batch-model"

type Search = Pick<URLSearchParams, "get" | "getAll">

export function farmPageCursors(search: Search, scope: string): string[] {
  if (search.get("listScope") !== scope) return []
  const cursors = search.getAll("beforeId")
  return cursors.every(farmRecordId) ? cursors : []
}

export const jobFilters = ["open", "review", "complete"] as const
export function selectedJobFilter(search: Search) {
  return jobFilters.find((key) => key === search.get("jobs"))
}

export function farmPageHref(
  scope: string,
  cursors: string[],
  path = farmBatchPath,
  jobs?: typeof jobFilters[number],
): string {
  if (!cursors.length && !jobs) return path
  const params = new URLSearchParams()
  if (jobs) params.set("jobs", jobs)
  if (cursors.length) params.set("listScope", scope)
  for (const cursor of cursors) params.append("beforeId", cursor)
  return `${path}?${params}`
}

/** Preserve the list cursor stack when opening evidence for a specific business date. */
export function farmSnapshotHref(
  detailHref: string,
  asOf: string,
  view: "metrics" | "history",
  eventId?: string,
) {
  const params = new URLSearchParams({ asOf, view })
  if (view === "history" && eventId) params.set("eventId", eventId)
  return `${detailHref}${detailHref.includes("?") ? "&" : "?"}${params}`
}
