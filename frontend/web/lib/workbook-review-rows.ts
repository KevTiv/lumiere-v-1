import type { WorkbookRevisionProposal } from "./guided-import-workbook"

type RevisionRow = WorkbookRevisionProposal["rows"][number]
export const workbookFilters = ["all", "conflict", "changed", "new", "missing", "unchanged"] as const
export type WorkbookFilter = typeof workbookFilters[number]
export type WorkbookPosition = { filter: WorkbookFilter; index: number }

export function workbookReviewRows(rows: readonly RevisionRow[]) {
  const groups = new Map<WorkbookFilter, RevisionRow[]>(workbookFilters.map((state) => [state, []]))
  for (const row of rows) groups.get(row.state)!.push(row)
  // Keep the original row order within each group. Blockers always come first.
  groups.set("all", workbookFilters.slice(1).flatMap((key) => groups.get(key)!))
  return groups
}

export function workbookPosition(
  groups: ReturnType<typeof workbookReviewRows>,
  saved: string | null,
): WorkbookPosition {
  if (saved) {
    try {
      const { filter, index } = JSON.parse(saved)
      if (groups.has(filter) && Number.isSafeInteger(index) && index >= 0 && index < groups.get(filter)!.length) {
        return { filter, index }
      }
    } catch {
      // Only a position is restored, never a reviewer decision.
    }
  }
  return { filter: groups.get("conflict")!.length ? "conflict" : "all", index: 0 }
}

export function nextWorkbookConflict(position: WorkbookPosition, count: number): WorkbookPosition {
  const inConflicts = position.filter === "conflict" || position.filter === "all" && position.index < count
  return { filter: "conflict", index: inConflicts && count > 0 ? (position.index + 1) % count : 0 }
}
