import assert from "node:assert/strict"
import test from "node:test"
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query"
import { FULL_CLIENT_SUBSCRIPTION_RESOURCES } from "@lumiere/stdb/erp-subscriptions"
import { setSubscriptionReady } from "@lumiere/stdb/live"
import { withAuthorizedWorkRealtimeResources } from "./realtime"
import {
  invalidateStdbQueryResources,
  realtimeQueryKeysForResource,
  typedStdbQueryKey,
} from "./stdb"

test("recovery covers the same query scopes as ordinary prefix invalidation", () => {
  const resources = ["auth", "contacts", "contracts", "form-configuration", "account-moves"]
  const keys: QueryKey[] = [
    ["typed-stdb", "contacts"],
    ["typed-stdb", "contacts", 7],
    ["contacts", "70"],
    ["current-user-profile-extra"],
    ["unrelated", "7"],
    ["auth-access", "7"],
  ]
  for (const org of [7, 8]) {
    for (const resource of resources) {
      for (const key of [typedStdbQueryKey(resource, org), ...realtimeQueryKeysForResource(resource, org)]) {
        keys.push(key, [...key, "company", 42, { page: 1 }])
      }
    }
  }

  function invalidated(org: number | bigint, batch: string[], recovery: boolean) {
    const client = new QueryClient()
    try {
      for (const key of keys) client.setQueryData(key, [])
      invalidateStdbQueryResources(client, org, batch, { cancelRefetch: !recovery })
      return keys.map((key) => client.getQueryState(key)?.isInvalidated)
    } finally {
      client.clear()
    }
  }

  try {
    for (const ready of [true, false]) {
      setSubscriptionReady(ready)
      for (const org of [7, 7n]) {
        for (const batch of [[], ["contacts"], ["account-moves", "contacts"], resources, [...resources].reverse()]) {
          assert.deepEqual(invalidated(org, batch, true), invalidated(org, batch, false))
        }
      }
    }
  } finally {
    setSubscriptionReady(false)
  }
})

test("recovery does one invalidation and refetch pass irrespective of resource count", (t) => {
  const client = new QueryClient()
  t.after(() => client.clear())
  const resources = withAuthorizedWorkRealtimeResources(FULL_CLIENT_SUBSCRIPTION_RESOURCES, true)
  const key = typedStdbQueryKey(resources[0]!, 7, 123)
  client.setQueryData(key, [])
  const scans = t.mock.method(client.getQueryCache(), "findAll")
  invalidateStdbQueryResources(client, 7, resources, { cancelRefetch: false })
  assert.equal(scans.mock.callCount(), 2)
  assert.equal(client.getQueryState(key)?.isInvalidated, true)
})

test("recovery reuses slow active reads, leaves inactive reads stale and permits normal cancellation", async (t) => {
  const client = new QueryClient()
  const pending: Array<{ signal: AbortSignal; finish: () => void }> = []
  const active = ["contacts", "7", "calendar-workspace", "actor"]
  const inactive = typedStdbQueryKey("contacts", 7, 42)
  client.setQueryData(inactive, [])
  const observer = new QueryObserver(client, {
    queryKey: active,
    initialData: "old",
    staleTime: Infinity,
    queryFn: ({ signal }) => new Promise<string>((resolve) => {
      pending.push({ signal, finish: () => resolve("fresh") })
    }),
  })
  const unsubscribe = observer.subscribe(() => {})
  t.after(() => {
    unsubscribe()
    client.clear()
  })

  for (let i = 0; i < 2; i++) {
    invalidateStdbQueryResources(client, 7, ["contacts", "auth"], { cancelRefetch: false })
  }
  assert.equal(pending.length, 1)
  assert.equal(pending[0]!.signal.aborted, false)
  assert.equal(client.getQueryState(inactive)?.isInvalidated, true)
  assert.equal(client.getQueryState(inactive)?.fetchStatus, "idle")

  invalidateStdbQueryResources(client, 7, ["auth"], { cancelRefetch: true })
  assert.equal(pending[0]!.signal.aborted, true)
  assert.equal(pending.length, 2)
  pending.forEach((request) => request.finish())
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(client.getQueryData(active), "fresh")
})
