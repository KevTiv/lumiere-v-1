import { fleetVehicleHref, moduleTabHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import type { MapPinData } from "@lumiere/ui/lib/map-types"
import { fleetEnumTag } from "../fleet/fleet-record"
import { fleetCompanyRows, fleetPosition } from "../fleet/fleet-workspace"

type Layer = "warehouse" | "vehicle" | "pos"

export interface MapRecord {
  id: string
  layer: Layer
  name: string
  href: string
  pin?: MapPinData
}

const readId = (value: unknown) => {
  const id = parseStrictU64(value)
  return id !== undefined && id > 0n ? id.toString() : undefined
}

function fieldText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

export function mapRecords({
  organizationId,
  companyId,
  vehicles,
  terminals,
  warehouses,
  warehouseGeo,
}: {
  organizationId: bigint
  companyId: bigint
  vehicles: readonly EntityRow[]
  terminals: readonly EntityRow[]
  warehouses: readonly EntityRow[]
  warehouseGeo: readonly EntityRow[]
}): MapRecord[] {
  const geoByWarehouse = new Map<string, EntityRow>()
  for (const geo of warehouseGeo) {
    const id = readId(geo.warehouseId ?? geo.warehouse_id)
    // Some projections carry only the warehouse ID. Reject a conflicting explicit scope.
    if (("companyId" in geo || "company_id" in geo) && parseStrictU64(geo.companyId ?? geo.company_id) !== companyId) continue
    if (id && parseStrictU64(geo.organizationId ?? geo.organization_id) === organizationId) {
      geoByWarehouse.set(id, geo)
    }
  }

  return [
    ...fleetCompanyRows(vehicles, organizationId, companyId).flatMap((row) =>
      mapRecord("vehicle", row, row, fleetVehicleHref, {
        driver: row.driverName ?? row.driver_name,
        status: fleetEnumTag(row.status)?.toLowerCase(),
        speed: fleetPosition(row)?.speedKmh,
      }),
    ),
    ...fleetCompanyRows(terminals, organizationId, companyId).flatMap((row) =>
      mapRecord("pos", row, row, (id) => `/pos?tab=admin&terminal=${id}`, {
        location: row.locationLabel ?? row.location_label,
        status: fleetEnumTag(row.status)?.toLowerCase(),
        open_orders: row.openOrders ?? row.open_orders,
      }),
    ),
    ...fleetCompanyRows(warehouses, organizationId, companyId).flatMap((row) => {
      const geo = geoByWarehouse.get(readId(row.id) ?? "")
      return mapRecord("warehouse", row, geo, (id) => moduleTabHref("warehouse", "warehouses", { id }), {
        city: geo?.city,
        manager: geo?.managerName ?? geo?.manager_name,
      })
    }),
  ]
}

function mapRecord(
  layer: Layer,
  row: EntityRow,
  coordinates: EntityRow | undefined,
  recordHref: (id: string) => string,
  data: MapPinData["data"],
): MapRecord[] {
  const recordId = readId(row.id)
  if (!recordId) return []
  const id = `${layer}-${recordId}`
  const name = fieldText(row.name) ?? recordId
  const position = coordinates && fleetPosition(coordinates)
  return [{
    id,
    layer,
    name,
    href: recordHref(recordId),
    pin: position && {
      id,
      layerId: layer,
      label: name,
      lat: position.latitude,
      lng: position.longitude,
      data,
    },
  }]
}
