// From frontend/web run node --expose-gc --import tsx scripts/benchmark-bom-options.ts
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { bomComponentOptions } from "../app/(modules)/manufacturing/manufacturing-live-create-forms"

// Keep the old selector as a reference, including its duplicate rule.
function reference(products: Parameters<typeof bomComponentOptions>[0]) {
  return products.flatMap((product) => {
    const uomId = optionalBigIntU64(product.uomId)
    if (!uomId || products.filter((candidate) => String(candidate.id) === String(product.id)).length !== 1) return []
    return [{ id: String(product.id), label: String(product.name), uomId: String(uomId) }]
  })
}

function measure(run: () => ReturnType<typeof bomComponentOptions>) {
  const times = []
  const result = run()
  for (let i = 0; i < 5; i++) {
    global.gc?.()
    const start = performance.now()
    const next = run()
    times.push(performance.now() - start)
    assert.deepEqual(next, result)
  }
  return { result, ms: times.sort((a, b) => a - b)[2]! }
}

for (const count of [100, 1_000, 5_000]) {
  const products = Array.from({ length: count }, (_, i) => ({ id: BigInt(i + 1), name: "item #" + i, uomId: 1n }))
  const before = measure(() => reference(products))
  const after = measure(() => bomComponentOptions(products))
  assert.deepEqual(after.result, before.result)
  console.log({ count, beforeMs: before.ms, afterMs: after.ms, speedup: before.ms / after.ms })
}
