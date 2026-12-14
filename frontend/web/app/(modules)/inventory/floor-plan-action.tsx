"use client"

import type { QueryRow } from "@lumiere/api-client"
import { useTranslation } from "@lumiere/i18n"
import { useWarehouse3DZones } from "@lumiere/query-hooks/hooks/inventory"
import { Button } from "@lumiere/ui/components/button"
import { floorPlanTarget } from "./stock-availability-selection"
import type { AvailabilityScope } from "./use-availability-source"

/** Only the open inventory record needs to check whether a floor plan exists. */
export function FloorPlanAction({
  scope,
  locationId,
  locations,
  warehouses,
  onOpen,
}: {
  scope: AvailabilityScope
  locationId: unknown
  locations: readonly QueryRow[]
  warehouses: readonly QueryRow[]
  onOpen: (target: { warehouseId: string; locationId: string }) => void
}) {
  const { t } = useTranslation()
  const zones = useWarehouse3DZones(scope.organizationId, scope.companyId)
  if (!zones.isSuccess || zones.isFetching || zones.isPaused) return null
  const target = floorPlanTarget(locationId, locations, warehouses, zones.data, scope)
  if (!target) return null
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => onOpen(target)}>
      {t("ui.stock3d.floorPlan.title")}
    </Button>
  )
}
