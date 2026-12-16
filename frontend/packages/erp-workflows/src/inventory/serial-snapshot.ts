import { firstNonNullKey, type RowValueMap } from "@lumiere/erp-shared/row-values"

import { rowId } from "../core/row"

export interface SerialSnapshot {
  serialId: string
}

/** Preflight checks existence only. Each reducer enforces its own starting state. */
export function captureSerialSnapshot<Input extends SerialSnapshot>(
  input: Input,
  rows: readonly RowValueMap[],
): SerialSnapshot | undefined {
  return rows.some((row) => rowId(row) === input.serialId)
    ? { serialId: input.serialId }
    : undefined
}

export function serialState(row: RowValueMap): string {
  return String(firstNonNullKey(row, "state") ?? "")
}
