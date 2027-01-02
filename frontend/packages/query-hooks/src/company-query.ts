"use client"

import { useErpSession } from "@lumiere/erp-session"
import type { QueryResourceKey } from "@lumiere/stdb/generated/query-registry"

import { fetchQueryList, rqBigIntKey } from "./http"
import type { QueryRowFor } from "@lumiere/stdb/query-row-map"

export function useActiveCompanyScope(organizationId: bigint) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId =
    activeCompanyReady && activeCompanyId != null && activeCompanyId > 0
      ? activeCompanyId
      : null
  return {
    companyId,
    enabled: organizationId > 0n && Boolean(activeCompanyReady) && companyId != null,
  }
}

export function companyScopedQueryPath(
  resource: string,
  companyId: bigint | number | null | undefined,
): string {
  return companyId != null && Number(companyId) > 0
    ? `/api/query/${resource}?companyId=${encodeURIComponent(String(companyId))}`
    : `/api/query/${resource}`
}

export function fetchCompanyScopedQueryList<Resource extends QueryResourceKey>(
  resource: Resource,
  companyId: bigint | number | null | undefined,
  errorMessage: string,
): Promise<QueryRowFor<Resource>[]> {
  return companyId != null && Number(companyId) > 0
    ? fetchQueryList<Resource>(
        `/api/query/${resource}?companyId=${encodeURIComponent(String(companyId))}`,
        errorMessage,
      )
    : fetchQueryList<Resource>(`/api/query/${resource}`, errorMessage)
}

export function companyScopedQueryKey(
  keyPrefix: string,
  organizationId: bigint,
  companyId: bigint | number | null | undefined,
) {
  return companyId != null && Number(companyId) > 0
    ? ([keyPrefix, rqBigIntKey(organizationId), "company", String(companyId)] as const)
    : ([keyPrefix, rqBigIntKey(organizationId)] as const)
}

export function companyScopedListQueryOptions<Resource extends QueryResourceKey>(
  resource: Resource,
  organizationId: bigint,
  errorMessage: string,
  companyId: bigint | number | null | undefined,
  options?: { staleTime?: number; keyPrefix?: string },
) {
  return {
    queryKey: companyScopedQueryKey(options?.keyPrefix ?? resource, organizationId, companyId),
    queryFn: () => fetchCompanyScopedQueryList(resource, companyId, errorMessage),
    staleTime: options?.staleTime ?? 30_000,
  }
}
