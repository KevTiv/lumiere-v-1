import {
  firstNonNullKey,
  firstOwnedKey,
  type RowValueMap,
} from "@lumiere/erp-shared/row-values"

import { recordRef } from "../core/record-ref"
import { rowId } from "../core/row"
import type { ObservedTransition } from "../core/transition"
import { defineWorkflow } from "../core/workflow"

export const replenishmentExecutionWorkflow = defineWorkflow({
  id: "inventory.replenishment.execute",
  resource: "replenishment_rule",
  module: "inventory",
})

export const REPLENISHMENT_EXECUTE_AFFECTS = [
  "replenishment-rules",
  "purchase-orders",
  "stock-pickings",
] as const

export interface ExecuteReplenishmentRuleInput {
  ruleId: string
  idempotencyKey: string
}

const requiredId = (row: RowValueMap, camel: string, snake: string): string => {
  const value = firstNonNullKey(row, camel, snake)
  return value == null ? "" : String(value)
}

const stateTag = (row: RowValueMap): string => {
  const value = firstNonNullKey(row, "state", "state")
  if (value != null && typeof value === "object" && "tag" in (value as object)) {
    return String((value as { tag: unknown }).tag).toLowerCase()
  }
  return String(value ?? "").toLowerCase()
}

/** The exact draft PO identity the buy-demand path creates, never guessed by newest/highest id. */
function partnerRefForRule(ruleId: string): string {
  return `RPL-${ruleId}`
}

/** The exact internal-transfer picking identity the transfer-demand path creates. */
function pickingNameForRule(ruleId: string): string {
  return `INT-RPL-${ruleId}`
}

/** Closed orders are not reused by the server, so they are never this run's demand. */
function matchingOpenPurchaseOrders(
  rows: readonly RowValueMap[],
  partnerRef: string,
): RowValueMap[] {
  return rows.filter(
    (row) =>
      requiredId(row, "partnerRef", "partner_ref") === partnerRef &&
      stateTag(row) !== "done" &&
      stateTag(row) !== "cancelled",
  )
}

function matchingOpenPickings(
  rows: readonly RowValueMap[],
  pickingName: string,
): RowValueMap[] {
  return rows.filter(
    (row) =>
      requiredId(row, "name", "name") === pickingName &&
      stateTag(row) !== "done" &&
      stateTag(row) !== "cancel",
  )
}

/**
 * The lists a run can be checked against. `undefined` means the list could not be read (usually
 * a denied permission). It must never be treated as an empty list.
 */
export interface ReplenishmentExecutionReads {
  rules?: readonly RowValueMap[]
  purchaseOrders?: readonly RowValueMap[]
  stockPickings?: readonly RowValueMap[]
}

export interface ReplenishmentExecutionSnapshot {
  ruleId: string
  partnerRef: string
  pickingName: string
  /** Comparable `last_run` before dispatch; undefined when the field could not be read. */
  lastRunBefore?: string
  purchaseOrdersReadable: boolean
  stockPickingsReadable: boolean
  poIdBefore?: string
  pickingIdBefore?: string
}

const findRule = (
  rows: readonly RowValueMap[] | undefined,
  ruleId: string,
): RowValueMap | undefined => rows?.find((row) => rowId(row) === ruleId)

/** Comparable `last_run`, or undefined when field permissions hide it. A never-run rule is "null". */
function lastRunStamp(rule: RowValueMap | undefined): string | undefined {
  if (!rule || !(Object.hasOwn(rule, "lastRun") || Object.hasOwn(rule, "last_run"))) return undefined
  return JSON.stringify(firstOwnedKey(rule, "lastRun", "last_run") ?? null, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  )
}

type RecordedDemand = { type: "none" } | { type: "buy" | "transfer"; id: string }

/** The demand the server recorded in the rule's `metadata` during its latest run. */
function recordedDemand(rule: RowValueMap): RecordedDemand | undefined {
  const raw = firstNonNullKey(rule, "metadata", "metadata")
  if (typeof raw !== "string") return undefined
  let parsed: { demand_type?: unknown; demand_id?: unknown } | null
  try {
    parsed = JSON.parse(raw) as typeof parsed
  } catch {
    return undefined
  }
  const type = parsed?.demand_type
  if (type === "none") return { type }
  const id = parsed?.demand_id
  if ((type !== "buy" && type !== "transfer") || !Number.isSafeInteger(id)) return undefined
  return { type, id: String(id) }
}

/**
 * Capture the rule's last run and any pre-existing demand — a draft PO (buy path) or an open
 * internal-transfer picking (transfer path) — for this rule's exact identity
 * immediately before dispatch. Which path a rule takes is determined server
 * side (a configured vendor takes the buy path; otherwise a source location
 * with stock takes the transfer path) and is not guessed here. More than one
 * compatible match on either readable side fails preflight instead of picking one by
 * iteration order. An unreadable side is recorded as such; the server still
 * reuses an open demand, so dispatching without it cannot create a duplicate.
 */
export function captureReplenishmentExecutionSnapshot(
  input: ExecuteReplenishmentRuleInput,
  reads: ReplenishmentExecutionReads,
): ReplenishmentExecutionSnapshot | undefined {
  const partnerRef = partnerRefForRule(input.ruleId)
  const pickingName = pickingNameForRule(input.ruleId)

  const poMatches = matchingOpenPurchaseOrders(reads.purchaseOrders ?? [], partnerRef)
  const pickingMatches = matchingOpenPickings(reads.stockPickings ?? [], pickingName)
  if (poMatches.length > 1 || pickingMatches.length > 1) return undefined

  return {
    ruleId: input.ruleId,
    partnerRef,
    pickingName,
    lastRunBefore: lastRunStamp(findRule(reads.rules, input.ruleId)),
    purchaseOrdersReadable: reads.purchaseOrders !== undefined,
    stockPickingsReadable: reads.stockPickings !== undefined,
    poIdBefore: poMatches[0] ? rowId(poMatches[0]) : undefined,
    pickingIdBefore: pickingMatches[0] ? rowId(pickingMatches[0]) : undefined,
  }
}

const purchaseOrderRef = (id: string) => recordRef("purchase_order", id, undefined, "inventory")
const stockPickingRef = (id: string) => recordRef("stock_picking", id, "inventory")

/** Confirm the outcome the server recorded on the rule, cross-checked against the readable list. */
function observeRecordedDemand(
  demand: RecordedDemand,
  snapshot: ReplenishmentExecutionSnapshot,
  reads: ReplenishmentExecutionReads,
): ObservedTransition {
  if (demand.type === "none") return { outcome: "applied", note: "restock_not_needed" }

  const buy = demand.type === "buy"
  const matches = buy
    ? reads.purchaseOrders && matchingOpenPurchaseOrders(reads.purchaseOrders, snapshot.partnerRef)
    : reads.stockPickings && matchingOpenPickings(reads.stockPickings, snapshot.pickingName)
  // The user cannot open the record, so do not offer or navigate to it.
  if (!matches) return { outcome: "applied", note: "restock_record_restricted" }

  const idBefore = buy ? snapshot.poIdBefore : snapshot.pickingIdBefore
  if (idBefore !== undefined && idBefore !== demand.id) return {}
  if (matches.length > 1 || (matches[0] && rowId(matches[0]) !== demand.id)) return {}

  const next = buy ? purchaseOrderRef(demand.id) : stockPickingRef(demand.id)
  const readableBefore = buy ? snapshot.purchaseOrdersReadable : snapshot.stockPickingsReadable
  const created = readableBefore && idBefore === undefined && matches.length === 1
  return { outcome: "applied", ...(created ? { createdRecords: [next] } : {}), next }
}

/**
 * Verify the outcome after `execute_replenishment_rule`.
 *
 * The server stamps `last_run` and records the demand on the rule in the same transaction, so an
 * advanced `last_run` is the primary evidence; an unchanged one means the run is not confirmed.
 *
 * When field permissions hide those fields, both demand lists must be readable instead:
 * a pre-existing demand (idempotent replay) must remain the exact same id, and
 * no prior demand requires exactly one new identity-matching row on exactly
 * one side — not both, and not neither.
 */
export function observeReplenishmentExecution(
  snapshot: ReplenishmentExecutionSnapshot,
  reads: ReplenishmentExecutionReads,
): ObservedTransition {
  const rule = findRule(reads.rules, snapshot.ruleId)
  const lastRun = lastRunStamp(rule)
  if (rule && lastRun !== undefined && snapshot.lastRunBefore !== undefined) {
    if (lastRun === snapshot.lastRunBefore) return {}
    const demand = recordedDemand(rule)
    if (demand) return observeRecordedDemand(demand, snapshot, reads)
  }

  if (
    !snapshot.purchaseOrdersReadable ||
    !snapshot.stockPickingsReadable ||
    !reads.purchaseOrders ||
    !reads.stockPickings
  ) {
    return {}
  }
  const poMatches = matchingOpenPurchaseOrders(reads.purchaseOrders, snapshot.partnerRef)
  const pickingMatches = matchingOpenPickings(reads.stockPickings, snapshot.pickingName)

  if (snapshot.poIdBefore) {
    if (poMatches.length !== 1 || rowId(poMatches[0] as RowValueMap) !== snapshot.poIdBefore) {
      return {}
    }
    return { outcome: "applied", next: purchaseOrderRef(snapshot.poIdBefore) }
  }

  if (snapshot.pickingIdBefore) {
    if (
      pickingMatches.length !== 1 ||
      rowId(pickingMatches[0] as RowValueMap) !== snapshot.pickingIdBefore
    ) {
      return {}
    }
    return { outcome: "applied", next: stockPickingRef(snapshot.pickingIdBefore) }
  }

  if (poMatches.length === 1 && pickingMatches.length === 0) {
    const ref = purchaseOrderRef(rowId(poMatches[0] as RowValueMap))
    return { outcome: "applied", createdRecords: [ref], next: ref }
  }

  if (pickingMatches.length === 1 && poMatches.length === 0) {
    const ref = stockPickingRef(rowId(pickingMatches[0] as RowValueMap))
    return { outcome: "applied", createdRecords: [ref], next: ref }
  }

  return {}
}
