"use client"

import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { apiFetch, rqBigIntKey } from "@lumiere/query-hooks/http"
import type { QueryResourceKey } from "@lumiere/stdb/generated/query-registry"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { StoredDashboardQueryError } from "@/hooks/stored-dashboard-source-state"
import { fetchStoredDashboardResource } from "@/hooks/stored-dashboard-resource"

export interface AvailabilityScope {
  organizationId: bigint
  companyId: bigint
}

/** Read all authorised pages once per scope. The native resource prefix keeps invalidations shared with the worklist. */
export function useAvailabilitySource(
  resource: QueryResourceKey,
  { organizationId, companyId }: AvailabilityScope,
  enabled = true,
) {
  const { identity } = useErpSession()
  const { currentUser, permissionsReady } = useRBAC()
  return useQuery({
    queryKey: [
      resource,
      rqBigIntKey(organizationId),
      "stock-availability",
      identity,
      String(companyId),
      currentUser?.id,
      currentUser?.roles,
      currentUser?.isSuperuser,
      permissionsReady,
    ],
    queryFn: ({ signal }) =>
      fetchStoredDashboardResource(apiFetch, resource, { companyId: String(companyId), signal }),
    enabled:
      enabled && permissionsReady === true && organizationId > 0n && companyId > 0n && Boolean(identity),
    staleTime: 30_000,
    retry: false,
  })
}

type SourceRead = Pick<
  ReturnType<typeof useAvailabilitySource>,
  "isFetching" | "isPaused" | "isPending" | "isError" | "error" | "data"
> & { refetch: () => unknown }

/** Incomplete, paused and stale-on-error reads must never feed a stock decision. */
export function availabilitySourceState(queries: readonly SourceRead[]): ModuleDataState {
  const onRetry = () => {
    for (const query of queries) void query.refetch()
  }
  if (
    queries.some(
      ({ error }) =>
        error instanceof StoredDashboardQueryError && (error.status === 401 || error.status === 403),
    )
  )
    return { status: "denied" }
  if (queries.some((query) => query.isError || query.isPaused)) return { status: "error", onRetry }
  if (queries.some((query) => query.isFetching || query.isPending)) return { status: "loading" }
  if (queries.some((query) => !query.data?.complete)) return { status: "partial", onRetry }
  return { status: "ready" }
}
