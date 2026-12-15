"use client"

import { skipToken, useQuery } from "@tanstack/react-query"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch } from "./api-fetch"
import { readProductVocabulary, type DictionaryScope } from "./product-vocabulary"

/** Keep pending permissions distinct from an authorized non-admin session. */
export function useVocabularyAdmin() {
  const { permissionsReady, isAdmin } = useRBAC()
  return permissionsReady ? isAdmin() : undefined
}

export function useProductVocabulary(scope: DictionaryScope | null) {
  return useQuery({
    queryKey: ["import-product-vocabulary", scope],
    queryFn: scope ? ({ signal }) => readProductVocabulary(apiFetch, scope, signal) : skipToken,
    gcTime: 0,
    retry: false,
    networkMode: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}
