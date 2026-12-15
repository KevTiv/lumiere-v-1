import { parseRecordId } from "@lumiere/erp-shared/u64"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import type { CreateWarehouseSyncIntentParams } from "@lumiere/stdb/types"
import { z } from "zod"
import {
  acceptsChangeSet,
  executeChangeSet,
  type ChangeSet,
  type OfflineOperationPolicy,
} from "./offline-change-set"
import { warehouseTransaction } from "./warehouse-sync-store"

const id = z.string().refine((value) => parseRecordId(value) !== undefined, "Expected a positive decimal ID")
const revision = id.refine((value) => (parseRecordId(value) ?? 0n) <= 9_223_372_036_854_775_807n)
const token = z.string().regex(/^[A-Za-z0-9._:-]+$/)
const deviceId = token.max(128)
const key = token.max(256)
const actor = z
  .string()
  .transform((s) => identityHex(s))
  .pipe(z.string())
const scopeSchema = z
  .object({
    organizationId: id,
    companyId: id,
    actorIdentity: actor,
    deviceId,
  })
  .strict()

const bytes = (limit: number) => z.string().refine((s) => new TextEncoder().encode(s).length <= limit)
const draftFields = { warehouseId: id, idempotencyKey: key.optional() }
const barcode = z
  .object({
    ...draftFields,
    opType: z.literal("barcode_scan"),
    payload: z
      .object({
        barcode: bytes(256).refine((s) => s.trim().length > 0),
        barcode_type: bytes(128).refine((s) => s.trim().length > 0),
        quantity: z.number().finite().positive().optional(),
        uom_id: id.optional(),
      })
      .strict(),
  })
  .strict()
const count = z
  .object({
    ...draftFields,
    opType: z.literal("cycle_count_line"),
    requestReview: z.boolean().optional(),
    chatOrigin: z
      .object({ sessionKey: z.string().regex(/^[A-Za-z0-9_-]{1,150}$/), messageId: id })
      .strict()
      .optional(),
    payload: z
      .object({
        cycle_count_id: id,
        product_id: id,
        location_id: id,
        uom_id: id,
        qty_counted: z.number().finite().nonnegative(),
        lot_id: id.optional(),
        notes: bytes(4096).optional(),
        base_cycle_updated_at_micros: revision.optional(),
        base_expected_qty: z.number().finite().nonnegative().optional(),
      })
      .strict(),
  })
  .strict()
const draftSchema = z.discriminatedUnion("opType", [barcode, count])
const reviewSchema = z.object({
  id,
  organizationId: id,
  companyId: id,
  warehouseId: id,
  createUid: actor,
  status: z.enum(["awaiting_approval", "approved", "applied", "failed"]),
  payload: z.string().max(32 * 1024),
})
const reviewPayload = count.shape.payload.required({
  base_cycle_updated_at_micros: true,
  base_expected_qty: true,
})

/** Validate every assigned count before rendering it. Never select another request for a stale link. */
export function warehouseCountReviews(
  input: unknown,
  scope: { organizationId: bigint; companyId: bigint; actorIdentity: string },
  intentId?: string,
) {
  const rows = z.array(reviewSchema).parse(input)
  const reviewer = actor.parse(scope.actorIdentity)
  const ids = new Set<string>()
  return rows.map((row) => {
    if (
      row.organizationId !== String(scope.organizationId) ||
      row.companyId !== String(scope.companyId) ||
      row.createUid === reviewer ||
      (intentId === undefined ? row.status !== "awaiting_approval" : row.id !== intentId) ||
      ids.has(row.id)
    )
      throw new Error("Invalid warehouse review scope")
    ids.add(row.id)
    return { ...row, count: reviewPayload.parse(JSON.parse(row.payload)) }
  })
}

const checkpoint = {
  ...scopeSchema.shape,
  schemaVersion: z.literal(1),
  idempotencyKey: key,
  createdAt: z.string().datetime(),
  syncState: z.enum([
    "queued",
    "submitting",
    "unknown",
    "pending",
    "awaiting_approval",
    "synced",
    "conflict",
    "failed",
  ]),
  claim: z.object({ token: key, expires: z.number().int() }).optional(),
  intentId: id.optional(),
  lastError: z.string().optional(),
}
const itemSchema = z.discriminatedUnion("opType", [barcode.extend(checkpoint), count.extend(checkpoint)])

export type WarehouseOutboxScope = z.infer<typeof scopeSchema>
export type WarehouseOutboxDraft = z.infer<typeof draftSchema>
export type WarehouseOutboxItem = z.infer<typeof itemSchema>
export type WarehouseOutboxOpType = WarehouseOutboxDraft["opType"]

export const warehouseOperationPolicies = {
  barcode_scan: { conflict: "append", managerReview: false },
  cycle_count_line: { conflict: "compare_revision", managerReview: true },
} as const satisfies Record<WarehouseOutboxOpType, OfflineOperationPolicy>

export interface WarehouseSyncTransport {
  create: (params: CreateWarehouseSyncIntentParams) => Promise<void>
  apply: (intentId: bigint) => Promise<void>
  lookup: (idempotencyKey: string) => Promise<unknown[]>
  isCurrent: () => boolean
}

export async function getOrCreateDeviceId(): Promise<string> {
  return warehouseTransaction(
    "settings",
    "readwrite",
    (store) => store.get("device"),
    (stored, store) => {
      if (stored !== undefined) return deviceId.parse(stored)
      const previous = window.localStorage.getItem("lumiere.warehouse-device-id")
      const value = deviceId.parse(previous ?? crypto.randomUUID())
      store.add(value, "device")
      return value
    },
  )
}

/** V0 records contain neither actor nor company. Never claim them for whoever signs in next. */
export async function quarantineLegacyWarehouseOutbox(input: WarehouseOutboxScope): Promise<boolean> {
  const scope = scopeSchema.parse(input)
  const legacyKey = `lumiere.warehouse-outbox.${scope.organizationId}.${scope.deviceId}`
  const raw = window.localStorage.getItem(legacyKey)
  const quarantineKey = ["quarantine", scope.organizationId, scope.deviceId]
  const quarantined = await warehouseTransaction(
    "settings",
    "readwrite",
    (store) => store.get(quarantineKey),
    (previous: unknown, store) => {
      const archived = previous === undefined ? [] : z.array(z.string()).parse(previous)
      if (raw !== null && raw !== "[]" && !archived.includes(raw)) {
        archived.push(raw)
        store.put(archived, quarantineKey)
      }
      return archived.length > 0
    },
  )
  // An interrupted migration can replay without duplicating or deleting a newer local update.
  if (raw !== null && window.localStorage.getItem(legacyKey) === raw)
    window.localStorage.removeItem(legacyKey)
  return quarantined
}

function scopeKey(scope: WarehouseOutboxScope): string[] {
  return [scope.organizationId, scope.companyId, scope.actorIdentity, scope.deviceId]
}

function checkedItem(raw: unknown, scope: WarehouseOutboxScope, requestId?: string): WarehouseOutboxItem {
  const result = itemSchema.safeParse(raw)
  if (!result.success) throw new Error("Warehouse journal entry is invalid or missing")
  const item = result.data
  const expected = scopeKey(scope)
  if (
    scopeKey(item).some((part, i) => part !== expected[i]) ||
    (requestId !== undefined && item.idempotencyKey !== requestId) ||
    (item.syncState === "submitting") !== Boolean(item.claim) ||
    (["synced", "pending", "awaiting_approval"].includes(item.syncState) && !item.intentId) ||
    (item.opType === "cycle_count_line" && item.chatOrigin && !item.requestReview) ||
    (item.syncState === "queued" && item.intentId)
  ) {
    throw new Error("Warehouse journal scope or checkpoint mismatch")
  }
  return item
}

export async function readWarehouseOutbox(input: WarehouseOutboxScope): Promise<WarehouseOutboxItem[]> {
  const scope = scopeSchema.parse(input)
  return warehouseTransaction(
    "intents",
    "readonly",
    (store) => store.index("scope").getAll(scopeKey(scope)),
    (items: unknown[]) =>
      items.map((item) => checkedItem(item, scope)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  )
}

// Keep the V1 journal representation and normalize only after validating scoped fields.
export function warehouseChangeSet(item: WarehouseOutboxItem): ChangeSet<WarehouseOutboxOpType> {
  const count = item.opType === "cycle_count_line" ? item : undefined
  const requestReview = count?.requestReview === true
  const baseline = count?.payload
  return {
    organizationId: item.organizationId,
    companyId: item.companyId,
    actorIdentity: item.actorIdentity,
    deviceId: item.deviceId,
    idempotencyKey: item.idempotencyKey,
    createdAt: item.createdAt,
    opType: item.opType,
    targetId: item.warehouseId,
    payload: JSON.stringify(
      item.opType === "barcode_scan" ? { ...item.payload, device_id: item.deviceId } : item.payload,
    ),
    baseRevision:
      baseline?.base_expected_qty !== undefined ? baseline.base_cycle_updated_at_micros : undefined,
    requestReview,
    metadata: requestReview
      ? JSON.stringify({ review: "manager", chatOrigin: count?.chatOrigin })
      : undefined,
  }
}

function sameProposal(a: ChangeSet, b: ChangeSet) {
  return (
    a.opType === b.opType && a.targetId === b.targetId && a.payload === b.payload && a.metadata === b.metadata
  )
}

export async function enqueueWarehouseOutboxItem(
  input: WarehouseOutboxScope,
  draft: WarehouseOutboxDraft,
): Promise<WarehouseOutboxItem> {
  const scope = scopeSchema.parse(input)
  const parsed = draftSchema.parse(draft)
  if (parsed.opType === "cycle_count_line" && parsed.chatOrigin && !parsed.requestReview) {
    throw new Error("Chat origin requires manager review")
  }
  const requestId = parsed.idempotencyKey ?? crypto.randomUUID()
  const item: WarehouseOutboxItem = {
    ...scope,
    ...parsed,
    idempotencyKey: requestId,
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    syncState: "queued",
  }
  const proposal = warehouseChangeSet(item)
  if (!acceptsChangeSet(proposal, warehouseOperationPolicies)) {
    throw new Error("A cycle count requires the original revision and expected quantity")
  }
  return warehouseTransaction(
    "intents",
    "readwrite",
    (store) => store.get([...scopeKey(scope), requestId]),
    (raw: unknown, store) => {
      if (raw === undefined) {
        store.add(item)
        return item
      }
      const existing = checkedItem(raw, scope, requestId)
      if (!sameProposal(warehouseChangeSet(existing), proposal)) {
        throw new Error("This warehouse request ID already belongs to a different observation")
      }
      return existing
    },
  )
}

function updateItem<T>(
  scope: WarehouseOutboxScope,
  requestId: string,
  update: (item: WarehouseOutboxItem, store: IDBObjectStore) => T,
): Promise<T> {
  return warehouseTransaction(
    "intents",
    "readwrite",
    (store) => store.get([...scopeKey(scope), key.parse(requestId)]),
    (raw: unknown, store) => update(checkedItem(raw, scope, requestId), store),
  )
}

export async function discardWarehouseOutboxItem(
  input: WarehouseOutboxScope,
  requestId: string,
): Promise<void> {
  const scope = scopeSchema.parse(input)
  await updateItem(scope, requestId, (item, store) => {
    if (item.syncState !== "queued") throw new Error("Only unsent observations can be discarded")
    store.delete([...scopeKey(scope), requestId])
  })
}

const receiptSchema = z.object({
  id,
  companyId: id,
  organizationId: id,
  createUid: actor,
  warehouseId: id,
  deviceId,
  idempotencyKey: key,
  opType: z.string(),
  payload: z.string(),
  metadata: z.string().nullish(),
  status: z.enum(["pending", "awaiting_approval", "approved", "applied", "failed"]),
  lastError: z.string().nullish(),
})

export function decodeWarehouseReceipt(value: unknown) {
  const parsed = receiptSchema.safeParse(value)
  if (!parsed.success) return undefined
  const { warehouseId, createUid, metadata, ...row } = parsed.data
  return { ...row, targetId: warehouseId, actorIdentity: createUid, metadata: metadata ?? undefined }
}

/** Atomically claim this observation across tabs, then fence late completions after a crash. */
export async function syncWarehouseOutboxItem(
  input: WarehouseOutboxScope,
  requestId: string,
  transport: WarehouseSyncTransport,
): Promise<WarehouseOutboxItem> {
  const scope = scopeSchema.parse(input)
  const token = crypto.randomUUID()
  const row = await updateItem(scope, requestId, (item, store) => {
    if (!transport.isCurrent()) throw new Error("Warehouse scope changed")
    if (
      ["conflict", "synced", "failed"].includes(item.syncState) ||
      (item.claim && item.claim.expires > Date.now())
    )
      return item
    const claimed: WarehouseOutboxItem = {
      ...item,
      syncState: "submitting",
      lastError: undefined,
      claim: { token, expires: Date.now() + 90_000 },
    }
    store.put(claimed)
    return claimed
  })
  if (row.claim?.token !== token) return row
  const { expires } = row.claim
  const proposal = warehouseChangeSet(row)
  const isCurrent = () => transport.isCurrent() && Date.now() < expires
  const result = await executeChangeSet(
    proposal,
    warehouseOperationPolicies,
    {
      isCurrent,
      lookup: (key) => transport.lookup(key),
      decode: decodeWarehouseReceipt,
      create: () =>
        transport.create({
          warehouseId: BigInt(proposal.targetId),
          idempotencyKey: proposal.idempotencyKey,
          opType: proposal.opType,
          deviceId: proposal.deviceId,
          payload: proposal.payload,
          metadata: proposal.metadata,
        }),
      checkpoint: (intentId) =>
        updateItem(scope, requestId, (current, store) => {
          if (
            !isCurrent() ||
            current.claim?.token !== token ||
            (current.intentId && current.intentId !== intentId) ||
            !sameProposal(proposal, warehouseChangeSet(current))
          ) {
            throw new Error("Warehouse claim or proposal changed")
          }
          store.put({ ...current, intentId })
        }),
      apply: (intentId) => transport.apply(BigInt(intentId)),
    },
    row.intentId,
  )
  return updateItem(scope, requestId, (item, store) => {
    if (item.claim?.token !== token || !sameProposal(proposal, warehouseChangeSet(item))) return item
    const saved = { ...item, ...result, claim: undefined }
    store.put(saved)
    return saved
  })
}
