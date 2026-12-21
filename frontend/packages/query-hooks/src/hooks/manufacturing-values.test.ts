import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient, type QueryKey } from "@tanstack/react-query"

import { refreshResources } from "./manufacturing-resources"
import { numeric, parseIdList, workorderIds } from "./manufacturing-values"

test("manufacturing quantities distinguish missing or invalid values from zero", () => {
  for (const value of ["", " ", null, false, {}, Infinity, 10n ** 500n]) {
    assert.equal(numeric(value), undefined)
  }
  assert.equal(numeric(" -1.5 "), -1.5)
  assert.equal(numeric(0n), 0)
})

test("work orders require distinct canonical string IDs, stock moves retain multiplicity", () => {
  assert.deepEqual(parseIdList([1n, "1"]), [1n, 1n])
  assert.equal(workorderIds([1n, "1"]), null)
  assert.deepEqual(workorderIds(["9007199254740993", 3n]), ["9007199254740993", "3"])
  for (const value of [null, "1", [1, 0], ["-1"], [Number.MAX_SAFE_INTEGER + 1]]) {
    assert.equal(parseIdList(value), null)
    assert.equal(workorderIds(value), null)
  }
})

const expected = {
  start: ["mrp-productions"],
  consume: ["mrp-productions", "stock-moves", "stock-quants"],
  produce: ["mrp-productions"],
  finish: [
    "mrp-productions", "stock-moves", "stock-quants", "mrp-production-costs",
    "mrp-productivity-costs", "account-moves", "account-move-lines",
  ],
  workorder: ["mrp-workorders", "mrp-workcenters", "mrp-productions"],
}

for (const action of Object.keys(expected) as (keyof typeof expected)[]) {
  test(action + " waits for all scoped manufacturing resources", async () => {
    const qc = new QueryClient()
    const keys: QueryKey[] = []
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    qc.invalidateQueries = (filters) => {
      if (filters?.queryKey) keys.push(filters.queryKey)
      return filters?.queryKey?.[0] === expected[action].at(-1) ? blocked : Promise.resolve()
    }
    let complete = false
    const refresh = refreshResources(qc, 9007199254740993n, action).then(() => { complete = true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(complete, false)
    // Subscription invalidations precede the explicit, awaited HTTP queries.
    assert.deepEqual(keys.slice(-expected[action].length), expected[action].map((r) => [r, "9007199254740993"]))
    release()
    await refresh
    assert.equal(complete, true)
  })
}
