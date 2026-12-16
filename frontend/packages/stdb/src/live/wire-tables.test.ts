import assert from "node:assert/strict"
import test from "node:test"

import type { DbConnection } from "../generated"
import { TableWireRegistry } from "./table-wire-registry"
import { wireSubscriptionTableCallbacks } from "./wire-tables"

function table() {
  const insert = new Set<() => void>()
  const update = new Set<() => void>()
  const remove = new Set<() => void>()
  const handle = {
    onInsert: insert.add.bind(insert),
    removeOnInsert: insert.delete.bind(insert),
    onUpdate: update.add.bind(update),
    removeOnUpdate: update.delete.bind(update),
    onDelete: remove.add.bind(remove),
    removeOnDelete: remove.delete.bind(remove),
  }
  return { handle, emit: () => [...insert, ...update, ...remove].forEach((fn) => fn()) }
}

test("single subscriptions normalize SQL handles, skip unknown or repeated tables and detach", () => {
  const stock = table()
  const conn = { db: { stock_move: stock.handle } } as unknown as DbConnection
  const calls: string[] = []
  const { dispose } = wireSubscriptionTableCallbacks(
    conn, ["stock-move", "missing", "stock-move"], (name) => calls.push(name),
  )
  stock.emit()
  dispose()
  dispose()
  stock.emit()
  assert.deepEqual(calls, ["stock-move", "stock-move", "stock-move"])
})

test("incremental subscriptions retain the first callback and allow tables without updates", () => {
  const first = table()
  const second = table()
  const db = {
    a: first.handle,
    b: { ...second.handle, onUpdate: undefined, removeOnUpdate: undefined },
  }
  const conn = { db } as unknown as DbConnection
  const registry = new TableWireRegistry()
  const calls: string[] = []
  registry.wireMore(conn, ["a"], (name) => calls.push(name))
  registry.wireMore(conn, ["a", "b"], (name) => calls.push("next " + name))
  first.emit()
  second.emit()
  registry.dispose()
  first.emit()
  second.emit()
  assert.deepEqual(calls, ["a", "a", "a", "next b", "next b"])
})
