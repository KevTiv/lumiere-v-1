// From frontend/packages/query-hooks, put the base revision next to the source:
// git show BASE:frontend/packages/query-hooks/src/hooks/cross-record-links.ts > src/hooks/before.ts
// node [--jitless] --import tsx benchmarks/subscription-links.ts src/hooks/before.ts
// rm src/hooks/before.ts
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { pathToFileURL } from "node:url"
import { subscriptionRecordLinks as after } from "../src/hooks/cross-record-links"

const baseline = process.argv[2]
assert(baseline, "Pass the path to the base revision of cross-record-links.ts")
const { subscriptionRecordLinks: before } = (await import(pathToFileURL(resolve(baseline)).href)) as {
  subscriptionRecordLinks: typeof after
}

const scope = { organizationId: 1n, companyId: 2n }
const tenant = { organizationId: "1", companyId: "2" }
const subscription = { ...tenant, id: "5" }

// Measure only the synchronous join. Fixture creation, assertions and printing are outside the timer.
function measure(rows: number, months: number, paymentsUnavailable = false) {
  const runs = Array.from({ length: months }, (_, i) => ({
    ...tenant,
    subscriptionId: subscription.id,
    invoiceMoveId: String(i + 1),
  }))
  const moves = Array.from({ length: rows }, (_, i) => ({
    ...tenant,
    id: String(i + 1),
    moveType: "OutInvoice",
    state: "Posted",
  }))
  const payments = paymentsUnavailable
    ? undefined
    : moves.map(({ id }) => ({
        ...tenant,
        id,
        state: "Paid",
        reconciledInvoiceIds: [id],
      }))
  const timings = { before: [] as number[], after: [] as number[] }
  const variants = { before, after }
  const expected = before(subscription, scope, runs, moves, payments)
  assert.equal(expected.status, "ready")
  assert.equal(expected.links.length, months * (paymentsUnavailable ? 1 : 2))
  const order: (keyof typeof variants)[] = ["before", "after"]
  for (let i = 0; i < 13; i++) {
    for (const variant of order) {
      const start = performance.now()
      const result = variants[variant](subscription, scope, runs, moves, payments)
      const duration = performance.now() - start
      assert.deepEqual(result, expected)
      if (i >= 2) timings[variant].push(duration)
    }
    order.reverse()
  }
  const median = (series: number[]) => series.sort((a, b) => a - b)[5]!
  const beforeMs = median(timings.before)
  const afterMs = median(timings.after)
  console.log({ rows, months, paymentsUnavailable, beforeMs, afterMs, speedup: beforeMs / afterMs })
}

measure(100, 1)
measure(1_000, 36)
measure(1_000, 120)
measure(1_000, 120, true)
if (!process.execArgv.includes("--jitless")) measure(10_000, 120)
