import type { RowValueMap } from "@lumiere/erp-shared/row-values"

import { recordRef } from "../core/record-ref"
import { rowId } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"
import { captureSerialSnapshot, serialState, type SerialSnapshot } from "./serial-snapshot"

export const serialUseWorkflow = defineWorkflow({
  id: "inventory.serial.use",
  resource: "stock_production_serial",
  module: "inventory",
})

export const SERIAL_USE_AFFECTS = ["stock-production-serials"] as const

export interface UseSerialInput {
  serialId: string
}

export type SerialUseSnapshot = SerialSnapshot
export const captureSerialUseSnapshot = captureSerialSnapshot<UseSerialInput>

/** Verify the exact serial converged to "in_use" after `use_serial`. */
export function observeSerialUse(
  _input: UseSerialInput,
  snapshot: SerialUseSnapshot,
  serialRows: readonly RowValueMap[],
): ObservedTransition {
  const serial = serialRows.find((row) => rowId(row) === snapshot.serialId)
  if (!serial || serialState(serial) !== "in_use") return {}
  const ref = recordRef("stock_production_serial", snapshot.serialId, "inventory")
  return { outcome: "applied", next: ref }
}
