import { parseRecordId } from "@lumiere/erp-shared/u64"
import { z } from "zod"
import { matchesChangeSet } from "../../../lib/offline-change-set"
import {
  decodeWarehouseReceipt,
  warehouseChangeSet,
  type WarehouseOutboxItem,
} from "../../../lib/warehouse-sync-outbox"

export type ReviewedCount = Extract<WarehouseOutboxItem, { opType: "cycle_count_line" }> & {
  intentId: string
}

export function isReviewedCount(
  item: WarehouseOutboxItem,
  scope: { organizationId: bigint; companyId: bigint; actorIdentity: string },
): item is ReviewedCount {
  return (
    item.opType === "cycle_count_line" &&
    item.syncState === "synced" &&
    item.requestReview === true &&
    !!parseRecordId(item.intentId) &&
    item.organizationId === String(scope.organizationId) &&
    item.companyId === String(scope.companyId) &&
    item.actorIdentity === scope.actorIdentity &&
    item.payload.lot_id === undefined &&
    item.payload.base_expected_qty !== undefined &&
    !!item.payload.base_cycle_updated_at_micros
  )
}

/** Recheck the actor-bound applied receipt. Local outbox status alone cannot authorize a posting. */
export function matchesReviewedReceipt(item: ReviewedCount, receipts: unknown[]) {
  const row = receipts.length === 1 ? decodeWarehouseReceipt(receipts[0]) : undefined
  return row?.status === "applied" && matchesChangeSet(warehouseChangeSet(item), row, item.intentId)
}

const id = z
  .unknown()
  .refine((value) => !!parseRecordId(value))
  .transform(String)
const quantity = z.number().finite().nonnegative()
const countRecord = z.object({
  data: z.object({
    id,
    organizationId: id,
    companyId: id,
    locationId: id,
    state: z.enum(["in_progress", "validated", "posted"]),
    lineIds: z.array(id).length(1).optional(),
  }),
  relations: z.object({
    lines: z
      .array(
        z.object({
          id,
          organizationId: id,
          cycleCountId: id,
          locationId: id,
          productId: id,
          uomId: id,
          lotId: z.null(),
          countedQty: quantity,
          expectedQty: quantity,
          isProcessed: z.boolean(),
        }),
      )
      .length(1),
  }),
})

/** The count owner authorizes sheets through the parent. Missing relations are not an empty session. */
export function reviewedCountSnapshot(item: ReviewedCount, input: unknown) {
  const { data, relations } = countRecord.parse(input)
  const [line] = relations.lines
  const count = item.payload
  if (
    data.id !== count.cycle_count_id ||
    data.organizationId !== item.organizationId ||
    data.companyId !== item.companyId ||
    data.locationId !== count.location_id ||
    (data.lineIds && data.lineIds[0] !== line.id) ||
    line.organizationId !== data.organizationId ||
    line.cycleCountId !== data.id ||
    line.locationId !== data.locationId ||
    line.productId !== count.product_id ||
    line.uomId !== count.uom_id ||
    line.expectedQty !== count.base_expected_qty ||
    line.countedQty !== count.qty_counted ||
    line.isProcessed !== (data.state === "posted")
  )
    throw new Error("Count sheet does not match the reviewed observation")
  return { state: data.state, line }
}

export type CountSnapshot = ReturnType<typeof reviewedCountSnapshot>

/** Each click authorizes one transition on the displayed sheet. Never retry a lost command. */
export async function advanceReviewedCount(
  displayed: CountSnapshot,
  read: () => Promise<CountSnapshot>,
  submit: () => Promise<unknown>,
) {
  const before = await read()
  if (before.state === "posted" || before.state !== displayed.state || before.line.id !== displayed.line.id)
    throw new Error("Count changed since review")
  await submit().catch(() => undefined)
  const after = await read()
  const expected = before.state === "in_progress" ? "validated" : "posted"
  if (after.state !== expected || after.line.id !== displayed.line.id)
    throw new Error("Count transition not confirmed")
  return after
}
