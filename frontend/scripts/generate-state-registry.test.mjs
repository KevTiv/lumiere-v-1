import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { buildRegistry, emitStateRegistry, readStateRegistry } from "./generate-state-registry.mjs"

const schema = {
  version: 1,
  enum_types: [{ rust_name: "SaleState", variants: ["Draft", "Cancelled"] }],
  tables: [{ sql_name: "sale_order", columns: [{ sql_name: "state", ty: { Enum: "SaleState" } }] }],
}
const fields = { saleOrderState: ["sale_order.state", "SaleState", { Cancel: "Cancelled" }] }
const sdk = `export const SaleState = __t.enum("SaleState", {
  Draft: __t.unit(),
  Cancelled: __t.unit(),
});`

test("generated state registry matches the pinned contract without requiring an installed SDK", () => {
  const registry = readStateRegistry()
  assert.equal(registry.version, 1)
  const path = new URL("../packages/erp-shared/src/state-registry.ts", import.meta.url)
  assert.equal(readFileSync(path, "utf8"), emitStateRegistry(registry))
})

test("IDs retain the schema order and exclude wire aliases", () => {
  const data = buildRegistry(schema, sdk, fields)
  assert.deepEqual(data.domains.saleOrderState.ids, ["Draft", "Cancelled"])
  assert.deepEqual(data.domains.saleOrderState.aliases, { Cancel: "Cancelled" })
})

test("field drift, missing variants, payloads, duplicate IDs and stale aliases fail generation", () => {
  const build = (types, definitions = fields) => buildRegistry(schema, types, definitions)
  assert.throws(() => build(sdk, { bad: ["sale_order.status", "SaleState"] }), /Expected SaleState/)
  assert.throws(() => build(sdk.replace("Draft:", "New:")), /same SaleState variants/)
  assert.throws(() => build(sdk.replace("unit()", "u64()")), /Unsupported variant/)
  assert.throws(() => build(sdk.replace("Draft:", "Cancelled:")), /Duplicate variant/)
  assert.throws(() => build(sdk + "\n" + sdk), /one generated unit enum/)
  for (const aliases of [{ Draft: "Cancelled" }, { Cancel: "Obsolete" }]) {
    assert.throws(
      () => build(sdk, { bad: ["sale_order.state", "SaleState", aliases] }),
      /Invalid legacy alias/,
    )
  }
})
