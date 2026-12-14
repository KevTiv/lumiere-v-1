import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"

export interface InsightPanel<T> {
  state: ModuleDataState
  value: T | null
}

export function insightId(value: unknown): string {
  const id = parseStrictU64(value)
  return id !== undefined && id > 0n ? String(id) : ""
}

/** A missing source or invalid calculation must never turn into a reported zero. */
export function insightPanel<T>(state: ModuleDataState, calculate: () => T): InsightPanel<T> {
  if (state.status !== "ready") return { state, value: null }
  try {
    return { state, value: calculate() }
  } catch {
    return { state: { status: "partial" }, value: null }
  }
}
