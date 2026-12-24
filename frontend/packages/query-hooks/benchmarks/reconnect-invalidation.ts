// Run from frontend/packages/query-hooks on each revision using the same script:
// node --import tsx benchmarks/reconnect-invalidation.ts
// node --jitless --import tsx benchmarks/reconnect-invalidation.ts 100
import { performance } from "node:perf_hooks"
import { QueryClient } from "@tanstack/react-query"
import { FULL_CLIENT_SUBSCRIPTION_RESOURCES } from "@lumiere/stdb/erp-subscriptions"
import { withAuthorizedWorkRealtimeResources } from "../src/hooks/realtime"
import { invalidateStdbQueryResources } from "../src/hooks/stdb"

const resources = withAuthorizedWorkRealtimeResources(FULL_CLIENT_SUBSCRIPTION_RESOURCES, true)
const sizes = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [100, 1000, 5000]

for (const size of sizes) {
  const client = new QueryClient()
  for (let i = 0; i < size; i++) {
    // Scope two thirds of the cache to the reconnecting organization.
    const resource = resources[i % resources.length]
    const company = 1 + Math.floor(i / resources.length)
    client.setQueryData(["typed-stdb", resource, i % 3 === 0 ? "8" : "7", "company", company], [])
  }
  const cache = client.getQueryCache()
  const findAll = cache.findAll.bind(cache)
  let scans = 0
  cache.findAll = (filters) => {
    scans++
    return findAll(filters)
  }

  for (const [mode, batch] of [
    ["change", ["account-moves"]],
    ["recovery", ["account-moves"]],
    ["recovery", resources.slice(0, 25)],
    ["recovery", resources],
  ] as const) {
    const times: number[] = []
    let invalidated = 0
    for (let i = 0; i < 6; i++) {
      scans = 0
      const start = performance.now()
      invalidateStdbQueryResources(client, 7, batch, { cancelRefetch: mode === "change" })
      const duration = performance.now() - start
      if (i > 0) times.push(duration)
      invalidated = 0
      for (const query of cache.getAll()) {
        if (query.state.isInvalidated) invalidated++
        query.setState({ isInvalidated: false })
      }
    }
    const medianMs = times.sort((a, b) => a - b)[2]
    console.log(JSON.stringify({ mode, size, resources: batch.length, scans, invalidated, medianMs }))
  }
  client.clear()
}
