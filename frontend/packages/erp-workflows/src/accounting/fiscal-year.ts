import { fiscalYearState, type FiscalYearStateId } from "@lumiere/erp-shared/state-registry"

const actions = {
  Draft: ["open", "edit", "delete"],
  Running: ["close", "edit"],
  Closed: [],
  Locked: [],
} as const satisfies Record<FiscalYearStateId, readonly string[]>

type FiscalYearAction = (typeof actions)[FiscalYearStateId][number]

/** UI availability only. The reducer checks authorization and open periods on dispatch. */
export function canPresentFiscalYearAction(row: { state?: unknown }, action: FiscalYearAction): boolean {
  const state = fiscalYearState.decode(row.state)
  if (state.kind === "unknown") return false
  const allowed: readonly FiscalYearAction[] = actions[state.id]
  return allowed.includes(action)
}
