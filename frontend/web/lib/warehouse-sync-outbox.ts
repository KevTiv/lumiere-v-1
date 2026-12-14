import { parseRecordId } from "@lumiere/erp-shared/u64"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import type { CreateWarehouseSyncIntentParams } from "@lumiere/stdb/types"
import { z } from "zod"
import { warehouseTransaction } from "./warehouse-sync-store"

const id = z.string().refine((value) => parseRecordId(value) !== undefined, "Expected a positive decimal ID")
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
    payload: z
      .object({
        cycle_count_id: id,
        product_id: id,
        location_id: id,
        uom_id: id,
        qty_counted: z.number().finite().nonnegative(),
        lot_id: id.optional(),
        notes: bytes(4096).optional(),
        base_cycle_updated_at_micros: id.optional(),
        base_expected_qty: z.number().finite().nonnegative().optional(),
      })
      .strict(),
  })
  .strict()
const draftSchema = z.discriminatedUnion("opType", [barcode, count])
const checkpoint = {
  ...scopeSchema.shape,
  schemaVersion: z.literal(1),
  idempotencyKey: key,
  createdAt: z.string().datetime(),
  syncState: z.enum(["queued", "submitting", "unknown", "pending", "synced", "conflict", "failed"]),
  claim: z.object({ token: key, expires: z.number().int() }).optional(),
  intentId: id.optional(),
  lastError: z.string().optional(),
}
const itemSchema = z.discriminatedUnion("opType", [barcode.extend(checkpoint), count.extend(checkpoint)])

export type WarehouseOutboxScope = z.infer<typeof scopeSchema>
export type WarehouseOutboxDraft = z.infer<typeof draftSchema>
export type WarehouseOutboxItem = z.infer<typeof itemSchema>
export type WarehouseOutboxOpType = WarehouseOutboxDraft["opType"]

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
    ((item.syncState === "synced" || item.syncState === "pending") && !item.intentId) ||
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

// Schema parsing fixes field order. Keep the exact payload stable for server replay.
function serializedPayload(item: WarehouseOutboxItem): string {
  return JSON.stringify(
    item.opType === "barcode_scan" ? { ...item.payload, device_id: item.deviceId } : item.payload,
  )
}

export async function enqueueWarehouseOutboxItem(
  input: WarehouseOutboxScope,
  draft: WarehouseOutboxDraft,
): Promise<WarehouseOutboxItem> {
  const scope = scopeSchema.parse(input)
  const parsed = draftSchema.parse(draft)
  const requestId = parsed.idempotencyKey ?? crypto.randomUUID()
  const item: WarehouseOutboxItem = {
    ...scope,
    ...parsed,
    idempotencyKey: requestId,
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    syncState: "queued",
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
      if (
        existing.opType !== item.opType ||
        existing.warehouseId !== item.warehouseId ||
        serializedPayload(existing) !== serializedPayload(item)
      ) {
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
  status: z.enum(["pending", "applied", "failed"]),
  lastError: z.string().nullish(),
})

type Result = Pick<WarehouseOutboxItem, "syncState" | "intentId" | "lastError">

/** No transport acknowledgment is a stock receipt. Verify the complete saved command. */
function reconcile(item: WarehouseOutboxItem, rows: unknown[]): Result {
  const parsed = z.array(receiptSchema).length(1).safeParse(rows)
  const row = parsed.success ? parsed.data[0] : undefined
  if (
    !row ||
    row.createUid !== item.actorIdentity ||
    row.organizationId !== item.organizationId ||
    row.companyId !== item.companyId ||
    row.deviceId !== item.deviceId ||
    row.warehouseId !== item.warehouseId ||
    row.idempotencyKey !== item.idempotencyKey ||
    row.opType !== item.opType ||
    row.payload !== serializedPayload(item) ||
    (item.intentId && row.id !== item.intentId)
  ) {
    return { syncState: "conflict", lastError: "The warehouse receipt does not match this observation" }
  }
  if (row.status === "failed") {
    return {
      syncState: row.lastError?.startsWith("conflict:") ? "conflict" : "failed",
      intentId: row.id,
      lastError: row.lastError ?? "Warehouse intent failed",
    }
  }
  return { syncState: row.status === "applied" ? "synced" : "pending", intentId: row.id }
}

async function submit(item: WarehouseOutboxItem, transport: WarehouseSyncTransport): Promise<Result> {
  const unavailable = {
    syncState: "unknown",
    lastError: "Receipt unavailable. Check status before retrying.",
  } as const
  const current = () => transport.isCurrent() && item.claim && item.claim.expires > Date.now()
  const lookup = async () => {
    if (!current()) throw new Error("Warehouse scope changed")
    const rows = await transport.lookup(item.idempotencyKey)
    if (!current() || !Array.isArray(rows)) throw new Error("Warehouse scope or response changed")
    return rows
  }
  let intentId = item.intentId
  try {
    let rows = await lookup()
    if (rows.length === 0 && !intentId) {
      // Only a successful scoped absence check permits an explicit same-key replay.
      if (!current()) return unavailable
      await transport
        .create({
          warehouseId: BigInt(item.warehouseId),
          idempotencyKey: item.idempotencyKey,
          opType: item.opType,
          deviceId: item.deviceId,
          payload: serializedPayload(item),
          metadata: undefined,
        })
        .catch(() => undefined) // The response can be lost after the commit.
      rows = await lookup()
    }
    if (!rows.length) return unavailable
    const receipt = reconcile(item, rows)
    if (receipt.syncState !== "pending" || !receipt.intentId) return receipt
    intentId = receipt.intentId
    if (!current()) return { ...unavailable, intentId }
    await transport.apply(BigInt(intentId)).catch(() => undefined)
    const finalRows = await lookup()
    if (!finalRows.length) return { ...unavailable, intentId }
    return reconcile({ ...item, intentId }, finalRows)
  } catch {
    return { ...unavailable, intentId }
  }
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
  const result = await submit(row, transport)
  return updateItem(scope, requestId, (item, store) => {
    if (item.claim?.token !== token) return item
    const saved = { ...item, ...result, claim: undefined }
    store.put(saved)
    return saved
  })
}
