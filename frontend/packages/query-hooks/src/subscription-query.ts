"use client"

import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"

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
    /** Scope cache key and HTTP query to the active operating company (default: true). */
    companyScoped?: boolean
  },
) {
  const qc = useQueryClient()
  const { subscriptionReady } = useSubscriptionCache()
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const scope = options?.scopeKey
  const companyScoped = options?.companyScoped !== false
  const scopedCompanyId =
    companyScoped && activeCompanyReady && activeCompanyId != null && activeCompanyId > 0
      ? activeCompanyId
      : null
  const useLiveCache = subscriptionReady && !scope && scopedCompanyId == null

  const baseKey = [resource, rqBigIntKey(organizationId)] as const
  const queryKey: QueryKey = scope
    ? scopedCompanyId != null
      ? [...baseKey, scope, "company", String(scopedCompanyId)]
      : [...baseKey, scope]
    : scopedCompanyId != null
      ? [...baseKey, "company", String(scopedCompanyId)]
      : [...baseKey]

  const path =
    scopedCompanyId != null
      ? `/api/query/${resource}?companyId=${encodeURIComponent(String(scopedCompanyId))}`
      : `/api/query/${resource}`

  const companyEnabled =
    !companyScoped || (Boolean(activeCompanyReady) && activeCompanyId != null && activeCompanyId > 0)
  const enabled = (options?.enabled ?? true) && companyEnabled

  return useQuery<QueryRowFor<K>[]>({
    queryKey,
    queryFn: async (): Promise<QueryRowFor<K>[]> => {
      if (useLiveCache) {
        for (const key of realtimeQueryKeysForResource(resource, organizationId)) {
          const cached = qc.getQueryData(key)
          if (Array.isArray(cached)) return cached as QueryRowFor<K>[]
        }
      }
      return fetchQueryList(path, `Failed to fetch ${resource}`) as Promise<QueryRowFor<K>[]>
    },
    staleTime: useLiveCache ? Number.POSITIVE_INFINITY : (options?.staleTime ?? 30_000),
    refetchOnMount: !useLiveCache,
    ...(useLiveCache ? { refetchOnWindowFocus: false } : {}),
    enabled,
    initialData:
      scope || companyScoped ? undefined : coalesceQueryInitialData(options?.initialData),
    ...(scope && { staleTime: 0, gcTime: 0, retry: false }),
  })
}

export function subscriptionKeysFor(
  resource: string,
  organizationId: bigint | number,
): QueryKey[] {
  return realtimeQueryKeysForResource(resource, organizationId) as QueryKey[]
}
