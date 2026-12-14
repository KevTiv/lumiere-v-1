import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import {
  discardWarehouseOutboxItem,
  enqueueWarehouseOutboxItem,
  getOrCreateDeviceId,
  quarantineLegacyWarehouseOutbox,
  readWarehouseOutbox,
  syncWarehouseOutboxItem,
  warehouseChangeSet,
  type WarehouseOutboxDraft,
  type WarehouseSyncTransport,
} from "./warehouse-sync-outbox"

const scope = { actorIdentity: "a".repeat(64), organizationId: "7", companyId: "2", deviceId: "reader" }
const scan = {
  idempotencyKey: "scan-A",
  opType: "barcode_scan",
  warehouseId: "3",
  payload: { barcode: "QR-42", barcode_type: "qr", quantity: 1 },
} satisfies WarehouseOutboxDraft
const count = {
  idempotencyKey: "count-B",
  opType: "cycle_count_line",
  warehouseId: "3",
  payload: {
    cycle_count_id: "8",
    product_id: "9007199254740993",
    location_id: "9",
    uom_id: "10",
    qty_counted: 0,
    base_cycle_updated_at_micros: "1777000000000000",
    base_expected_qty: 5,
  },
} satisfies WarehouseOutboxDraft

// Stage writes separately so a quota failure *after* request success still aborts the transaction.
function browser(t: TestContext) {
  const local = new Map<string, string>([["lumiere.warehouse-device-id", "reader"]])
  const data = new Map<string, unknown>()
  let quota = false
  const database = {
    close() {},
    transaction(name: string, _mode: string, options: { durability: string }) {
      assert.equal(options.durability, "strict")
      const key = (k: unknown) => name + JSON.stringify(k)
      const pending = new Map(data)
      const read = (result: unknown) => {
        const request = { result: structuredClone(result), onsuccess: () => {} }
        queueMicrotask(() => {
          request.onsuccess()
          if (aborted) return
          if (quota) return tx.onabort()
          data.clear()
          pending.forEach((value, k) => data.set(k, value))
          tx.oncomplete()
        })
        return request
      }
      const write = (value: Record<string, unknown>, k?: unknown) =>
        pending.set(
          key(
            k ?? [
              value.organizationId,
              value.companyId,
              value.actorIdentity,
              value.deviceId,
              value.idempotencyKey,
            ],
          ),
          structuredClone(value),
        )
      let aborted = false
      const tx = {
        oncomplete: () => {},
        onabort: () => {},
        abort() {
          aborted = true
          tx.onabort()
        },
        objectStore: () => ({
          get: (k: unknown) => read(data.get(key(k))),
          put: write,
          add: write,
          delete: (k: unknown) => pending.delete(key(k)),
          index: () => ({
            getAll: (k: string[]) =>
              read(
                [...data].filter(([id]) => id.startsWith(key(k).slice(0, -1) + ",")).map(([, row]) => row),
              ),
          }),
        }),
      }
      return tx
    },
  }
  Object.assign(globalThis, {
    window: {
      localStorage: {
        getItem: (k: string) => local.get(k) ?? null,
        removeItem: (k: string) => local.delete(k),
      },
    },
    indexedDB: {
      open() {
        const open = { result: database, onsuccess: () => {} }
        queueMicrotask(() => open.onsuccess())
        return open
      },
    },
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "indexedDB")
  })
  return {
    local,
    data,
    failCommit: (fail: boolean) => {
      quota = fail
    },
  }
}

function transport() {
  const rows: Array<Record<string, unknown>> = []
  const actions: string[] = []
  const api: WarehouseSyncTransport = {
    isCurrent: () => true,
    lookup: async (key) => rows.filter((row) => row.idempotencyKey === key),
    create: async (params) => {
      actions.push("create")
      rows.push({
        ...params,
        ...scope,
        createUid: scope.actorIdentity,
        warehouseId: params.warehouseId.toString(),
        id: "9007199254740997",
        status: params.metadata ? "awaiting_approval" : "pending",
      })
      throw new Error("response lost after creation")
    },
    apply: async (id) => {
      actions.push("apply")
      assert.equal(id, 9007199254740997n)
      rows[0]!.status = "applied"
      throw new Error("response lost after applying")
    },
  }
  return { rows, actions, api }
}

test("capture commits once per key and rejects changed or invalid observations", async (t) => {
  const storage = browser(t)
  storage.failCommit(true)
  await assert.rejects(enqueueWarehouseOutboxItem(scope, scan), /storage failed/)
  storage.failCommit(false)
  assert.deepEqual(await readWarehouseOutbox(scope), [])
  await assert.rejects(enqueueWarehouseOutboxItem({ ...scope, actorIdentity: "unknown" }, scan))
  const first = await enqueueWarehouseOutboxItem(scope, scan)
  assert.deepEqual(await enqueueWarehouseOutboxItem(scope, scan), first)
  await assert.rejects(
    enqueueWarehouseOutboxItem(scope, { ...scan, warehouseId: "4" }),
    /different observation/,
  )
  await enqueueWarehouseOutboxItem(scope, count)
  for (const invalid of [
    { ...scan, payload: { ...scan.payload, quantity: 0 } },
    { ...scan, payload: { ...scan.payload, barcode: "  " } },
    { ...scan, payload: { ...scan.payload, device_id: "forged" } },
    { ...count, payload: { ...count.payload, qty_counted: Number.NaN } },
    { ...count, payload: { ...count.payload, product_id: "18446744073709551616" } },
  ])
    await assert.rejects(enqueueWarehouseOutboxItem(scope, invalid))
  assert.equal((await readWarehouseOutbox({ ...scope, actorIdentity: "0x" + "A".repeat(64) })).length, 2)
  for (const other of [
    { actorIdentity: "b".repeat(64) },
    { companyId: "3" },
    { organizationId: "8" },
    { deviceId: "mobile" },
  ]) {
    assert.deepEqual(await readWarehouseOutbox({ ...scope, ...other }), [])
  }
  await discardWarehouseOutboxItem(scope, scan.idempotencyKey)
  assert.equal((await readWarehouseOutbox(scope)).length, 1)
})

test("legacy rows are quarantined only after durable archival, without assigning the current user", async (t) => {
  const storage = browser(t)
  assert.equal(await getOrCreateDeviceId(), "reader")
  const legacy = "lumiere.warehouse-outbox.7.reader"
  storage.local.set(legacy, JSON.stringify([scan]))
  storage.failCommit(true)
  await assert.rejects(quarantineLegacyWarehouseOutbox(scope))
  assert.ok(storage.local.has(legacy))
  storage.failCommit(false)
  assert.equal(await quarantineLegacyWarehouseOutbox(scope), true)
  assert.equal(storage.local.has(legacy), false)
  assert.equal(await quarantineLegacyWarehouseOutbox(scope), true)
  assert.deepEqual(await readWarehouseOutbox(scope), [])
})

test("lost acknowledgments are reconciled via one exact receipt, preserving u64 IDs", async (t) => {
  browser(t)
  const { rows, actions, api } = transport()
  const item = await enqueueWarehouseOutboxItem(scope, count)
  const confirmed = await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  assert.equal(confirmed.syncState, "synced")
  assert.equal(confirmed.intentId, "9007199254740997")
  assert.deepEqual(JSON.parse(String(rows[0]!.payload)), count.payload)
  await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  assert.deepEqual(actions, ["create", "apply"])
  await assert.rejects(discardWarehouseOutboxItem(scope, item.idempotencyKey), /unsent/)
})

test("unreadable results stay uncertain, an actor switch stops apply, and a mismatched receipt conflicts", async (t) => {
  browser(t)
  const { rows, actions, api } = transport()
  const item = await enqueueWarehouseOutboxItem(scope, scan)
  const sync = () => syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  api.isCurrent = () => rows.length === 0
  assert.equal((await sync()).syncState, "unknown")
  api.isCurrent = () => true
  const lookup = api.lookup
  api.lookup = async () => {
    throw new Error("offline")
  }
  assert.equal((await sync()).syncState, "unknown")
  api.lookup = lookup
  rows[0]!.createUid = "b".repeat(64)
  assert.equal((await sync()).syncState, "conflict")
  assert.deepEqual(actions, ["create"])
})

test("an apply acknowledgment cannot conceal a stale count committed as failed", async (t) => {
  browser(t)
  const { rows, api } = transport()
  api.apply = async () => {
    rows[0]!.status = "failed"
    rows[0]!.lastError = "conflict: quantity changed"
  }
  const item = await enqueueWarehouseOutboxItem(scope, count)
  const saved = await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  assert.equal(saved.syncState, "conflict")
  assert.equal(saved.lastError, "conflict: quantity changed")
})

test("a missing previously confirmed intent is never created again", async (t) => {
  browser(t)
  const { rows, actions, api } = transport()
  const item = await enqueueWarehouseOutboxItem(scope, scan)
  api.apply = async () => {
    throw new Error("apply outcome unknown")
  }
  const first = await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  assert.equal(first.syncState, "pending")
  assert.equal(first.intentId, "9007199254740997")
  rows.length = 0
  const later = await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  assert.equal(later.syncState, "unknown")
  assert.equal(later.intentId, first.intentId)
  assert.deepEqual(actions, ["create"])
})

test("a changed payload or ambiguous receipt is held before apply", async (t) => {
  browser(t)
  for (const tamper of ["payload", "deviceId", "companyId", "duplicate"]) {
    const { rows, api, actions } = transport()
    const item = await enqueueWarehouseOutboxItem(scope, { ...scan, idempotencyKey: tamper })
    const lookup = api.lookup
    api.lookup = async (key) => {
      if (!rows.length) return []
      if (tamper === "duplicate") return [...rows, ...rows]
      rows[0]![tamper] = "1234"
      return lookup(key)
    }
    const result = await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
    assert.equal(result.syncState, "conflict")
    assert.deepEqual(actions, ["create"])
  }
})

const chatOrigin = { sessionKey: "inventory_1", messageId: "18446744073709551615" }
const reviewed = { ...count, requestReview: true, chatOrigin } satisfies WarehouseOutboxDraft

test("the captured proposal binds its scope, baseline, review and optional chat origin to one request", async (t) => {
  browser(t)
  const item = await enqueueWarehouseOutboxItem(scope, reviewed)
  assert.deepEqual(warehouseChangeSet(item), {
    ...scope,
    idempotencyKey: reviewed.idempotencyKey,
    targetId: reviewed.warehouseId,
    createdAt: item.createdAt,
    opType: reviewed.opType,
    baseRevision: reviewed.payload.base_cycle_updated_at_micros,
    payload: JSON.stringify(reviewed.payload),
    requestReview: true,
    metadata: JSON.stringify({ review: "manager", chatOrigin }),
  })
  for (const draft of [
    count,
    { ...count, requestReview: true },
    {
      ...reviewed,
      chatOrigin: { ...chatOrigin, messageId: "33" },
    },
  ]) {
    await assert.rejects(enqueueWarehouseOutboxItem(scope, draft), /different observation/)
  }
  const withoutChat = await enqueueWarehouseOutboxItem(scope, {
    ...count,
    idempotencyKey: "no-chat",
    requestReview: true,
  })
  assert.equal(warehouseChangeSet(withoutChat).metadata, JSON.stringify({ review: "manager" }))
})

test("invalid origins and counts without the original revision and quantity never enter the queue", async (t) => {
  browser(t)
  for (const draft of [
    { ...count, chatOrigin },
    { ...reviewed, chatOrigin: { ...chatOrigin, sessionKey: "other/tenant" } },
    { ...reviewed, chatOrigin: { ...chatOrigin, messageId: "18446744073709551616" } },
    { ...reviewed, chatOrigin: { ...chatOrigin, messageId: "01" } },
    { ...count, payload: { ...count.payload, base_cycle_updated_at_micros: undefined } },
    { ...count, payload: { ...count.payload, base_cycle_updated_at_micros: "9223372036854775808" } },
    { ...count, payload: { ...count.payload, base_expected_qty: undefined } },
  ])
    await assert.rejects(enqueueWarehouseOutboxItem(scope, draft))
  const invalidScan = { ...scan, requestReview: true }
  await assert.rejects(enqueueWarehouseOutboxItem(scope, invalidScan))
  assert.deepEqual(await readWarehouseOutbox(scope), [])
})

test("a legacy count missing its original baseline stays reviewable and never dispatches", async (t) => {
  const { data } = browser(t)
  const item = await enqueueWarehouseOutboxItem(scope, count)
  for (const key of data.keys()) {
    data.set(key, { ...item, payload: { ...count.payload, base_expected_qty: undefined } })
  }
  const { api, actions } = transport()
  assert.equal((await syncWarehouseOutboxItem(scope, item.idempotencyKey, api)).syncState, "conflict")
  assert.deepEqual(actions, [])
  assert.equal((await readWarehouseOutbox(scope))[0]?.syncState, "conflict")
})

test("manager review waits for a verified decision and recovers a lost apply receipt without dispatching twice", async (t) => {
  browser(t)
  const item = await enqueueWarehouseOutboxItem(scope, reviewed)
  const { api, rows, actions } = transport()
  const sync = () => syncWarehouseOutboxItem(scope, item.idempotencyKey, api)
  const submitted = await sync()
  assert.equal(submitted.syncState, "awaiting_approval")
  assert.equal(rows[0]!.metadata, JSON.stringify({ review: "manager", chatOrigin }))
  assert.deepEqual(await readWarehouseOutbox(scope), [submitted])
  assert.equal((await sync()).syncState, "awaiting_approval")
  assert.deepEqual(actions, ["create"])

  rows[0]!.status = "approved"
  const lookup = api.lookup
  api.lookup = async (key) => {
    if (rows[0]!.status === "applied") throw new Error("offline after commit")
    return lookup(key)
  }
  const uncertain = await sync()
  assert.equal(uncertain.syncState, "unknown")
  assert.equal(uncertain.intentId, submitted.intentId)
  api.lookup = lookup
  assert.equal((await sync()).syncState, "synced")
  assert.deepEqual(actions, ["create", "apply"])
})

test("review rejection, policy downgrade and mismatched chat correlation never dispatch", async (t) => {
  browser(t)
  for (const [key, change] of Object.entries({
    rejection: { status: "failed", lastError: "Manager rejected the count" },
    downgrade: { status: "pending" },
    missing: { status: "approved", metadata: null },
    changed: { status: "approved", metadata: JSON.stringify({ review: "manager" }) },
    other: { status: "approved", id: "77" },
  })) {
    await enqueueWarehouseOutboxItem(scope, { ...reviewed, idempotencyKey: key })
    const { api, rows, actions } = transport()
    const sync = () => syncWarehouseOutboxItem(scope, key, api)
    assert.equal((await sync()).syncState, "awaiting_approval")
    Object.assign(rows[0]!, change)
    assert.equal((await sync()).syncState, key === "rejection" ? "failed" : "conflict")
    await sync()
    assert.deepEqual(actions, ["create"])
  }
})

test("apply cannot start before the receipt ID commits locally", async (t) => {
  const storage = browser(t)
  const item = await enqueueWarehouseOutboxItem(scope, scan)
  const { api, rows, actions } = transport()
  const lookup = api.lookup
  api.lookup = async (key) => {
    if (rows.length) storage.failCommit(true)
    return lookup(key)
  }
  await assert.rejects(syncWarehouseOutboxItem(scope, item.idempotencyKey, api), /storage failed/)
  assert.deepEqual(actions, ["create"])
})
