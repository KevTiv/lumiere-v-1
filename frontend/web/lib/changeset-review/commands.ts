import {
  canStage,
  isNative,
  hasSelection,
  parseChangeset,
  type Changeset,
  type Group,
  type PreviewScope,
  type Review,
} from "./model"

export type Producer = "erp" | "harness"
type Edit = "stage" | "unstage" | "exclude" | "include" | "save"
export type ReviewAction =
  | { action: Edit; groupId: string; note: string }
  | { action: "recommend"; groupId: string; itemId: string; note: string }
  | { action: "stageAll"; note: string }
  | { action: "approve"; note: string }
  | { action: "merge" | "cancel" | "recover" }

export type ReviewFailure = "denied" | "stale" | "invalid" | "uncertain"

export function isExcluded(group: Group, excluded: Set<string>) {
  return excluded.has(group.id) || !!group.dependencies?.some((key) => excluded.has(key))
}

export function readyGroups(groups: Group[], review: Review) {
  const active = hasSelection(review)
  const staged = new Set(active ? review.staged : [])
  const excluded = new Set(active ? review.excluded : [])
  if (groups.some((g) => staged.has(g.id) && isNative(g))) return []
  return groups.filter(
    (g) => !isNative(g) && canStage(g) && !isExcluded(g, excluded) && !staged.has(g.id),
  )
}

// A command references the server comparison. It never contains financial values,
// identities supplied by a model, or a client-computed selection digest.
function command(data: Changeset, edit: ReviewAction) {
  const review = data.review
  if (!review) return null
  const note = "note" in edit ? edit.note.trim() : ""
  if ([...note].length > 500 || note.includes("\0")) return null
  const { status, selection } = review
  switch (edit.action) {
    case "approve":
      return status === "draft" && selection && review.staged.length && note
        ? { action: "approve", selection, note }
        : null
    case "merge":
      return status === "approved" && review.canApply === true && selection && review.staged.length
        ? { action: "merge", selection }
        : null
    case "recover":
      return status === "stale" && review.canRecover && selection
        ? { action: "recover", selection }
        : null
    case "cancel":
      return hasSelection(review) ? { action: "cancel" } : null
  }

  const staged = new Set(hasSelection(review) ? review.staged : [])
  const excluded = new Set(hasSelection(review) ? review.excluded : [])
  let focus = review.focus
  if (edit.action === "stageAll") {
    const ready = readyGroups(data.groups, review)
    if (!ready.length) return null
    for (const group of ready) staged.add(group.id)
    focus = ready[0].id
  } else {
    const group = data.groups.find((g) => g.id === edit.groupId)
    if (!group) return null
    focus = group.id
    switch (edit.action) {
      case "recommend":
        if (
          group.kind !== "conflict" ||
          group.reason !== "possible_duplicate" ||
          excluded.has(group.id) ||
          !group.reports?.some((r) => r.itemId === edit.itemId)
        )
          return null
        return {
          action: "stage",
          staged: [...staged],
          excluded: [...excluded],
          focus,
          note,
          preferReport: edit.itemId,
        }
      case "stage":
        if (!canStage(group) || isExcluded(group, excluded)) return null
        if (
          staged.size &&
          (isNative(group) || data.groups.some((g) => staged.has(g.id) && isNative(g)))
        )
          return null
        staged.add(group.id)
        break
      case "unstage":
        if (!staged.delete(group.id)) return null
        break
      case "exclude":
        excluded.add(group.id)
        for (const candidate of data.groups) {
          if (isExcluded(candidate, excluded)) staged.delete(candidate.id)
        }
        break
      case "include":
        if (!isExcluded(group, excluded)) return null
        excluded.delete(group.id)
        for (const key of group.dependencies ?? []) excluded.delete(key)
        break
    }
  }
  return { action: "stage", staged: [...staged], excluded: [...excluded], focus, note }
}

function allowsWrite(data: Changeset, producer: Producer, adapter: Group["adapter"]) {
  // V1 servers enforce access without a capability list.
  return !data.writeAccess || data.writeAccess[producer]?.includes(adapter) === true
}

// Staging saves a review decision. The company release applies to approval and merge.
export function disabledWriteAdapters(data: Changeset, producer: Producer) {
  const disabled = new Set<Group["adapter"]>()
  if (data.review && data.writeAccess) {
    for (const group of data.groups) {
      if (!allowsWrite(data, producer, group.adapter) && canStage(group))
        disabled.add(group.adapter)
    }
  }
  return [...disabled]
}

export function canWrite(data: Changeset, producer: Producer) {
  const staged = new Set(data.review?.staged)
  return data.groups.every((g) => !staged.has(g.id) || allowsWrite(data, producer, g.adapter))
}

export async function submitReview(
  fetcher: typeof fetch,
  scope: PreviewScope,
  producer: Producer,
  data: Changeset,
  edit: ReviewAction,
): Promise<Changeset | ReviewFailure> {
  const body = command(data, edit)
  if (!data.review || !body) return "invalid"
  if (
    data.taskId !== scope.taskId ||
    data.companyId !== String(scope.companyId) ||
    data.organizationId !== String(scope.organizationId)
  )
    return "denied"
  if ((edit.action === "approve" || edit.action === "merge") && !canWrite(data, producer))
    return "denied"
  try {
    const response = await fetcher(
      "/api/import-tasks/" + encodeURIComponent(scope.taskId) + "/changeset",
      {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          companyId: scope.companyId,
          revision: data.revision,
          version: data.review.version,
          producer,
          requestKey: crypto.randomUUID().replaceAll("-", ""),
        }),
      },
    )
    if (response.status === 401 || response.status === 403 || response.status === 404)
      return "denied"
    if (response.status === 409) return "stale"
    if (response.status === 400 || response.status === 422) return "invalid"
    if (!response.ok) return "uncertain"
    const result = parseChangeset(await response.json(), scope)
    if (result === "denied") return result
    if (result === "unavailable" || !result.review || result.review.version <= data.review.version)
      return "uncertain"
    return result
  } catch {
    // A disconnected caller may have already committed. Resolve by fresh GET.
    return "uncertain"
  }
}
