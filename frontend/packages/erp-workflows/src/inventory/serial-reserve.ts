import type { RowValueMap } from "@lumiere/erp-shared/row-values"

import { recordRef } from "../core/record-ref"
import { rowId } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"
import { captureSerialSnapshot, serialState, type SerialSnapshot } from "./serial-snapshot"

export const serialReserveWorkflow = defineWorkflow({
  id: "inventory.serial.reserve",
  resource: "stock_production_serial",
  module: "inventory",
})

export const SERIAL_RESERVE_AFFECTS = ["stock-production-serials"] as const

export interface ReserveSerialInput {
  serialId: string
}

export type SerialReserveSnapshot = SerialSnapshot
export const captureSerialReserveSnapshot = captureSerialSnapshot<ReserveSerialInput>

/** Verify the exact serial converged to "reserved" after `reserve_serial`. */
export function observeSerialReserve(
  _input: ReserveSerialInput,
  snapshot: SerialReserveSnapshot,
  serialRows: readonly RowValueMap[],
): ObservedTransition {
  const serial = serialRows.find((row) => rowId(row) === snapshot.serialId)
  if (!serial || serialState(serial) !== "reserved") return {}
  const ref = recordRef("stock_production_serial", snapshot.serialId, "inventory")
  return { outcome: "applied", next: ref }
}
