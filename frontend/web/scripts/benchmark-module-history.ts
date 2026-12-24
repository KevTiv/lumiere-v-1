// From frontend/web on both revisions, run node --import tsx scripts/benchmark-module-history.ts.
// Use --jitless before --import to measure with V8's optimizing compiler disabled.
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { filterModuleHistoryRows, resolveModuleHistoryFilter } from "@lumiere/ui/lib/module-history-filter"

function measure(timeZone: string, count: number, days: number) {
  const filter = resolveModuleHistoryFilter("sales", "orders", "30d", {
    timeZone,
    now: new Date("2026-03-31T12:00Z"),
  })
  const rows = Array.from({ length: count }, (_, id) => ({
    id,
    dateOrder: new Date(Date.UTC(2026, 2, 31 - (id % days))).toISOString().slice(0, 10),
  }))
  const expected = rows.filter(({ id }) => id % days < 30).map(({ id }) => id)
  const times: number[] = []
  for (let i = 0; i < 6; i++) {
    const start = performance.now()
    const result = filterModuleHistoryRows(rows, filter)
    const duration = performance.now() - start
    assert.deepEqual(result.map(({ id }) => id), expected)
    if (i > 0) times.push(duration)
  }
  console.log({ timeZone, count, days, matches: expected.length, medianMs: times.sort((a, b) => a - b)[2] })
}

measure("Africa/Kigali", 100, 30)
measure("Africa/Kigali", 1_000, 30)
measure("Africa/Kigali", 5_000, 90)
measure("Africa/Kigali", 1_000, 1_000)
measure("UTC", 5_000, 90)
