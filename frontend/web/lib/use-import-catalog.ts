"use client"

import { skipToken, useQuery } from "@tanstack/react-query"
import { fetchQueryListState } from "@lumiere/query-hooks/http"

type CatalogScope = { organizationId: bigint; companyId: number; identity: string }

/** Duplicate review needs a strict read. A malformed list must never become an empty catalog. */
export function useImportCatalog(resource: "products" | "contacts" | null, scope: CatalogScope | null) {
  return useQuery({
    queryKey: [
      resource,
      scope?.organizationId.toString(),
      "import-review",
      scope?.companyId,
      scope?.identity,
    ],
    queryFn:
      resource && scope
        ? async () => {
            const path =
              resource === "products"
                ? "/api/query/products"
                : `/api/query/contacts?companyId=${scope.companyId}`
            const result = await fetchQueryListState(path)
            if (result.status !== "ready" && result.status !== "empty") throw new Error(result.message)
            return result.rows
          }
        : skipToken,
    retry: false,
    gcTime: 0,
  })
}
