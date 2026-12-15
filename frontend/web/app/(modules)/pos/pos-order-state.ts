import { posOrderState, type PosOrderStateId } from "@lumiere/erp-shared/state-registry"

const groups = {
  Draft: "inactive",
  Cancelled: "inactive",
  Paid: "recorded",
  Done: "recorded",
  Invoiced: "recorded",
} as const satisfies Record<PosOrderStateId, "inactive" | "recorded">

/** A recorded ticket may still be partially paid. Revenue requires separate payment evidence. */
export function ticketState(value: unknown) {
  const state = posOrderState.decode(value)
  if (state.kind === "unknown") return { id: null, group: "unknown" } as const
  return { id: state.id, group: groups[state.id] }
}
