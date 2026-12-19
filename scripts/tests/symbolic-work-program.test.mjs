import { strict as assert } from "node:assert"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import test from "node:test"

const wire = readFileSync(new URL("../../crates/policy-core/src/symbolic/expense-v2.json", import.meta.url), "utf8").trimEnd()
const digest = (domain, value) => createHash("sha256").update(domain).update("\0").update(JSON.stringify(value)).digest("hex")

test("the pinned v2 bytes round-trip across JS and Rust without rounding the revision", () => {
  const manifest = JSON.parse(wire)
  assert.equal(JSON.stringify(manifest), wire)
  assert.equal(typeof manifest.version, "string")
  assert.equal(BigInt(manifest.version), 2n ** 64n - 1n)
  assert.deepEqual(manifest.design.blocks, ["posting", "count_and_total", "receipts"])
  assert.equal(digest("lumiere:expense-design:v1", manifest.design), manifest.designDigest)
  assert.equal(digest("lumiere:work-program:v2", manifest), "1373ed95f7aa0bf766a6729b33f233f83e7b081c853f1d2f192e7266b3c5ce0e")
  manifest.design.blocks.reverse()
  assert.notEqual(digest("lumiere:expense-design:v1", manifest.design), manifest.designDigest)
})
