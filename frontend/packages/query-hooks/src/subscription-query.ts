"use client"

import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query"

import { isSubscriptionReady, useSubscriptionCache } from "@lumiere/stdb/live"

import { coalesceQueryInitialData, fetchQueryList, rqBigIntKey } from "./http"
import {
  invalidateStdbQueryResources,
  isInvalidationOnlyResource,
  realtimeQueryKeysForResource,
} from "./hooks/stdb"
import type { QueryRowFor, QueryRowResourceKey } from "@lumiere/stdb/query-row-map"

/**
 * Skip React Query invalidation when the browser STDB subscription cache is active.
 */
export function invalidateResourceQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint | number,
  resources: readonly string[],
): void {
  if (isSubscriptionReady() && !resources.some(isInvalidationOnlyResource)) return
  invalidateStdbQueryResources(qc, organizationId, resources)
}

/**
 * Resource list query that prefers subscription-seeded React Query cache, with HTTP fallback.
 */
export function useSubscriptionAwareQuery<K extends QueryRowResourceKey>(
  resource: K,
  organizationId: bigint,
  options?: {
    initialData?: QueryRowFor<K>[]
    enabled?: boolean
    staleTime?: number
    /** Require a fresh, session-authorized HTTP projection for sensitive views. */
    scopeKey?: string
  },
) {
  const qc = useQueryClient()
  const { subscriptionReady } = useSubscriptionCache()
  const scope = options?.scopeKey
  const useLiveCache = subscriptionReady && !scope

  return useQuery<QueryRowFor<K>[]>({
    queryKey: scope ? [resource, rqBigIntKey(organizationId), scope] : [resource, rqBigIntKey(organizationId)],
    queryFn: async (): Promise<QueryRowFor<K>[]> => {
      if (useLiveCache) {
        for (const key of realtimeQueryKeysForResource(resource, organizationId)) {
          const cached = qc.getQueryData(key)
          if (Array.isArray(cached)) return cached as QueryRowFor<K>[]
        }
      }
      return fetchQueryList(`/api/query/${resource}`, `Failed to fetch ${resource}`) as Promise<QueryRowFor<K>[]>
    },
    staleTime: useLiveCache ? Number.POSITIVE_INFINITY : (options?.staleTime ?? 30_000),
    refetchOnMount: !useLiveCache,
    refetchOnWindowFocus: !useLiveCache,
    enabled: options?.enabled,
    initialData: scope ? undefined : coalesceQueryInitialData(options?.initialData),
    ...(scope && { staleTime: 0, gcTime: 0, retry: false }),
  })
}

export function subscriptionKeysFor(
  resource: string,
  organizationId: bigint | number,
): QueryKey[] {
  return realtimeQueryKeysForResource(resource, organizationId) as QueryKey[]
}
