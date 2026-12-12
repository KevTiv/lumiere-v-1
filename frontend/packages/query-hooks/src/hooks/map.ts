"use client"

import { useQuery } from "@tanstack/react-query"
import { fetchQueryListState } from "../http"

type MapResource = "fleet-vehicles" | "pos-terminals" | "warehouse-geo" | "warehouses"

export type MapQueryScope = {
  organizationId: bigint
  companyId: bigint
  identity: string
}

function useMapRead(resource: MapResource, scope: MapQueryScope, enabled: boolean) {
  return useQuery({
    // Keep the subscription invalidation prefix. The map uses a state
    // envelope, so it must never share the ordinary record list cache.
    queryKey: [resource, String(scope.organizationId), "map", String(scope.companyId), scope.identity],
    queryFn: () => fetchQueryListState(`/api/query/${resource}?companyId=${scope.companyId}`),
    enabled,
    staleTime: 15_000,
  })
}

export function useFleetVehicles(scope: MapQueryScope, enabled: boolean) {
  return useMapRead("fleet-vehicles", scope, enabled)
}

export function usePosTerminals(scope: MapQueryScope, enabled: boolean) {
  return useMapRead("pos-terminals", scope, enabled)
}

export function useWarehouseGeo(scope: MapQueryScope, enabled: boolean) {
  return useMapRead("warehouse-geo", scope, enabled)
}

export function useMapWarehouses(scope: MapQueryScope, enabled: boolean) {
  return useMapRead("warehouses", scope, enabled)
}
