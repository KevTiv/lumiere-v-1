import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient } from "@tanstack/react-query"
import { invalidateCapacity } from "./capacity-refresh"

const capacity = "resource-capacity-by-employee"
const forecast = "capacity-forecast-by-employee"
const utilisation = "resource-utilisation-by-employee"
const hr = "hr-capacity-forecast"
const org = 9007199254740993n

for (const [change, expected] of [
  ["booking", [capacity, forecast]],
  ["timesheet", [capacity, forecast, utilisation]],
  ["attendance", [hr]],
  ["schedule", [capacity, forecast, utilisation, hr]],
] as const) {
  test(`${change} refreshes the affected windows in the current organisation`, async () => {
    const client = new QueryClient()
    try {
      const resources = [capacity, forecast, utilisation, hr, "employees"]
      for (const resource of resources) {
        client.setQueryData([resource, String(org)], [])
        client.setQueryData([resource, "4"], [])
      }
      await invalidateCapacity(client, org, change)
      assert.deepEqual(resources.filter((name) => client.getQueryState([name, String(org)])?.isInvalidated), expected)
      assert.ok(resources.every((name) => !client.getQueryState([name, "4"])?.isInvalidated))
    } finally {
      client.clear()
    }
  })
}
