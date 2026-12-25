"use client"

import { CanvasWorkspace } from "@lumiere/ui/composed/canvas-workspace"
import { usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { OperationalPageComposition } from "../../../components/operational-page-composition"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useCallback, useMemo, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  DashboardHeader,
  FormModal,
  MapLayerLegend,
  MissingOrganization,
  mergeSelectOptionsForFields,
  type FormConfig,
} from "@lumiere/ui"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import type { MapPinData } from "@lumiere/ui/lib/map-types"
import { defaultMapLayers } from "@lumiere/ui/lib/map-pin-configs"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { MapPin } from "lucide-react"
import { useFleetVehicles, useMapWarehouses, usePosTerminals, useWarehouseGeo, type MapQueryScope } from "@lumiere/query-hooks/hooks/map"
import {
  useCreateFleetVehicle,
  useUpdateVehiclePosition,
} from "@lumiere/query-hooks/hooks/fleet"
import { fleetVehicleRowsToSelectOptions } from "@/lib/form-lookup"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import { useMapModuleSubscription } from "@/lib/module-subscription-hooks"
import { fleetCompanyRows, fleetPosition } from "../fleet/fleet-workspace"
import { selectedMapLayer } from "@/lib/specialist-navigation"
import { mapRecords, type MapRecord } from "./map-records"

// SSR-safe: import directly from file, not the barrel (leaflet needs browser APIs)
const MapView = dynamic(
  () => import("@lumiere/ui/map-components/map-view").then((m) => m.MapView),
  { ssr: false, loading: () => <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading map…</div> }
)

const MAP_CENTER: [number, number] = [30, 10]

type FleetMapAction = "createVehicle" | "updatePosition"

const layers = defaultMapLayers.map((layer) => ({
  ...layer,
  fields: layer.fields.filter(({ key }) =>
    key !== "stock_value" && key !== "total_products" && key !== "daily_revenue" && key !== "last_updated",
  ),
}))

const fleetMapFormIds = {
  createVehicle: "fleet-create-vehicle",
  updatePosition: "fleet-update-position",
} as const

function fleetMapForms(t: (key: string) => string): Record<FleetMapAction, FormConfig> {
  return {
    createVehicle: {
      id: fleetMapFormIds.createVehicle,
      title: t("map.fleet.create"),
      submitLabel: t("map.fleet.create"),
      sections: [
        {
          id: "vehicle",
          fields: [
            { id: "vehicle-name", type: "text", name: "name", label: "Name", required: true },
            { id: "vehicle-type", type: "text", name: "vehicleType", label: "Vehicle type", required: true },
            { id: "license-plate", type: "text", name: "licensePlate", label: "License plate", width: "1/2" },
            { id: "driver-name", type: "text", name: "driverName", label: "Driver name", width: "1/2" },
          ],
        },
      ],
    },
    updatePosition: {
      id: fleetMapFormIds.updatePosition,
      title: t("map.fleet.updatePosition"),
      submitLabel: t("map.fleet.updatePosition"),
      sections: [
        {
          id: "vehicle-select",
          fields: [
            {
              id: "vehicle-id",
              type: "select",
              name: "vehicleId",
              label: t("map.fleet.selectVehicle"),
              required: true,
              width: "full",
              options: [],
            },
          ],
        },
        {
          id: "position",
          fields: [
            { id: "vehicle-lat", type: "number", name: "latitude", label: "Latitude", required: true, width: "1/2" },
            { id: "vehicle-lng", type: "number", name: "longitude", label: "Longitude", required: true, width: "1/2" },
            { id: "vehicle-speed", type: "number", name: "speedKmh", label: "Speed km/h", width: "1/3" },
            { id: "vehicle-heading", type: "number", name: "heading", label: "Heading", width: "1/3" },
            { id: "vehicle-status", type: "text", name: "status", label: "Status", required: true, width: "1/3" },
          ],
        },
      ],
    },
  }
}

interface MapClientProps {
  organizationId?: number
}

export function MapClient({ organizationId }: MapClientProps) {
  const { identity, activeCompanyReady, activeCompanyId } = useErpSession()
  const { t } = useTranslation()
  const { permissionsReady, checkPermission } = useRBAC()
  const requestedLayer = useSearchParams().get("layer")

  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />
  if (!activeCompanyReady || !permissionsReady) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <PageSkeleton kind="workspace" aria-label={t("map.loadingResources", { defaultValue: "Loading map resources…" })} />
      </div>
    )
  }
  if (!checkPermission("module:map", "read").allowed) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title={t("map.title")} />
        <ModuleDataNotice
          state={{
            status: "denied",
            message: t("map.accessDenied", { defaultValue: "You do not have access to the map." }),
          }}
        />
      </div>
    )
  }
  if (!identity || !activeCompanyId || activeCompanyId <= 0) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title={t("map.title")} />
        <ModuleDataNotice state={{ status: "denied", message: t("map.fleet.companyRequired") }} />
      </div>
    )
  }
  const scope = { identity, organizationId: BigInt(organizationId), companyId: BigInt(activeCompanyId) }
  const layer = selectedMapLayer(requestedLayer, (resource) => checkPermission(resource, "read").allowed)
  if (requestedLayer && !layer) {
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        <DashboardHeader title={t("map.title")} />
        <ModuleDataNotice state={{ status: "denied", message: t("map.layersDenied") }} />
      </div>
    )
  }
  return <MapClientLoaded key={[identity, organizationId, activeCompanyId, layer].join(":")} scope={scope} layer={layer} />
}

function MapClientLoaded({ scope, layer }: { scope: MapQueryScope; layer: MapRecord["layer"] | null }) {
  useMapModuleSubscription()
  const { organizationId: orgId, companyId } = scope
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const router = useRouter()
  const [visibleLayers, setVisibleLayers] = useState<Set<string>>(
    () => new Set(layer ? [layer] : layers.filter((item) => item.defaultVisible !== false).map((item) => item.id))
  )
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()
  const canRead = (resource: string) => checkPermission(resource, "read").allowed
  const canReadFleet = !!selectedMapLayer("vehicle", canRead)
  const canReadPos = !!selectedMapLayer("pos", canRead)
  const canReadWarehouse = !!selectedMapLayer("warehouse", canRead)
  const canCreateVehicle = canReadFleet && checkPermission("fleet_vehicle", "create").allowed
  const canUpdatePosition = canReadFleet && checkPermission("fleet_vehicle", "update").allowed
  const vehiclesQuery = useFleetVehicles(scope, canReadFleet)
  const posTerminalsQuery = usePosTerminals(scope, canReadPos)
  const warehouseGeosQuery = useWarehouseGeo(scope, canReadWarehouse)
  const warehousesQuery = useMapWarehouses(scope, canReadWarehouse)
  const vehicles = useMemo(
    () => canReadFleet ? fleetCompanyRows(vehiclesQuery.data?.rows ?? [], orgId, companyId) : [],
    [canReadFleet, vehiclesQuery.data, orgId, companyId],
  )
  const records = useMemo(() => mapRecords({
    organizationId: orgId,
    companyId,
    vehicles,
    terminals: canReadPos ? posTerminalsQuery.data?.rows ?? [] : [],
    warehouses: canReadWarehouse ? warehousesQuery.data?.rows ?? [] : [],
    warehouseGeo: canReadWarehouse ? warehouseGeosQuery.data?.rows ?? [] : [],
  }), [orgId, companyId, vehicles, canReadPos, posTerminalsQuery.data, canReadWarehouse, warehousesQuery.data, warehouseGeosQuery.data])
  const pins = useMemo(() => records.flatMap((record) => record.pin ? [record.pin] : []), [records])

  const openPin = useCallback((pin: MapPinData) => {
    const record = records.find(({ id }) => id === pin.id)
    if (record) router.push(record.href)
  }, [records, router])
  const createFleetVehicle = useCreateFleetVehicle(orgId, companyId)
  const updateVehiclePosition = useUpdateVehiclePosition(orgId, companyId)
  const [fleetAction, setFleetAction] = useState<FleetMapAction | null>(null)
  const [vehicleError, setVehicleError] = useState<string | null>(null)

  const vehicleOptions = useMemo(() => {
    const fromApi = fleetVehicleRowsToSelectOptions(vehicles)
    if (fromApi.length > 0) return fromApi
    return [{ value: "", label: t("map.fleet.empty"), disabled: true }]
  }, [vehicles, t])

  const fleetFormConfig = useMemo(() => {
    if (!fleetAction) return null
    const base = fleetMapForms(t)[fleetAction]
    if (fleetAction === "updatePosition") {
      return mergeSelectOptionsForFields(base, { vehicleId: vehicleOptions })
    }
    return base
  }, [fleetAction, t, vehicleOptions])

  const toggleLayer = (id: string) =>
    setVisibleLayers((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const isFleetPending = createFleetVehicle.isPending || updateVehiclePosition.isPending

  const handleCreateFleetVehicle = async (data: Record<string, unknown>) => {
    setVehicleError(null)
    try {
      if (!canCreateVehicle) throw new Error(t("map.accessDenied", { defaultValue: "You do not have access to the map." }))
      await createFleetVehicle.mutateAsync({
        name: String(data.name ?? "Fleet Vehicle"),
        vehicleType: String(data.vehicleType ?? "truck"),
        licensePlate: data.licensePlate != null && String(data.licensePlate).trim() !== "" ? String(data.licensePlate) : null,
        driverName: data.driverName != null && String(data.driverName).trim() !== "" ? String(data.driverName) : null,
      })
      setFleetAction(null)
    } catch (e) {
      setVehicleError(e instanceof Error ? e.message : String(e))
      throw e
    }
  }

  const handleUpdateVehiclePosition = async (data: Record<string, unknown>) => {
    setVehicleError(null)
    try {
      if (!canUpdatePosition) throw new Error(t("map.accessDenied", { defaultValue: "You do not have access to the map." }))
      const vehicleId = String(data.vehicleId ?? "")
      if (!vehicleOptions.some((option) => option.value === vehicleId && vehicleId !== "")) {
        throw new Error(t("map.fleet.selectVehicle"))
      }
      const position = fleetPosition(data)
      if (!position) {
        throw new Error(t("map.invalidCoordinates", { defaultValue: "Enter a valid latitude and longitude." }))
      }
      await updateVehiclePosition.mutateAsync({
        vehicleId,
        latitude: position.latitude,
        longitude: position.longitude,
        speedKmh: Number(data.speedKmh) || 0,
        heading: Number(data.heading) || 0,
        status: String(data.status ?? "active"),
      })
      setFleetAction(null)
    } catch (e) {
      setVehicleError(e instanceof Error ? e.message : String(e))
      throw e
    }
  }

  const handleFleetSubmit = async (data: Record<string, unknown>) => {
    if (fleetAction === "createVehicle") await handleCreateFleetVehicle(data)
    else if (fleetAction === "updatePosition") await handleUpdateVehiclePosition(data)
  }

  const resources = [
    ...(canReadFleet ? [vehiclesQuery] : []),
    ...(canReadPos ? [posTerminalsQuery] : []),
    ...(canReadWarehouse ? [warehousesQuery, warehouseGeosQuery] : []),
  ]
  const visibleRecords = records.filter((record) => visibleLayers.has(record.layer))
  const isLoading = resources.some((query) => query.isLoading)
  const hasDenied = resources.some((query) => query.data?.status === "denied")
  const hasUnavailable = resources.some((query) => query.isError || query.data?.status === "unavailable")
  const isLiveData = visibleRecords.length > 0 && !isLoading && !hasDenied && !hasUnavailable
  const layerOptions = layers.filter((layer) =>
    layer.id === "vehicle" ? canReadFleet : layer.id === "pos" ? canReadPos : canReadWarehouse,
  )
  const controls = (
    <div className="space-y-4">
      {(canCreateVehicle || canUpdatePosition) && (
        <div className="flex flex-col gap-2">
          {canCreateVehicle && <Button variant="outline" disabled={isFleetPending} onClick={() => setFleetAction("createVehicle")}>
            {t("map.fleet.create")}
          </Button>}
          {canUpdatePosition && <Button variant="outline" disabled={isFleetPending || vehicles.length === 0} onClick={() => setFleetAction("updatePosition")}>
            {t("map.fleet.updatePosition")}
          </Button>}
        </div>
      )}
      {isLoading ? <p role="status">{t("map.loadingResources", { defaultValue: "Loading map resources…" })}</p> : null}
      {hasDenied || resources.length === 0 ? <p role="status" data-testid="map-resource-state">
        {t("map.layersDenied", { defaultValue: "Some map layers are unavailable to your role." })}
      </p> : null}
      {hasUnavailable ? <div role="alert" className="space-y-2" data-testid="map-resource-state">
        <p>{t("map.layersUnavailable", { defaultValue: "Some map records could not be loaded." })}</p>
        <Button variant="outline" onClick={() => { void Promise.all(resources.map((query) => query.refetch())) }}>{t("common.retry")}</Button>
      </div> : null}
      {visibleRecords.length ? (
        <ul className="divide-y" aria-label={t("map.recordList", { defaultValue: "Map records" })}>
          {visibleRecords.map((record) => (
            <li key={record.id}>
              <Link className="flex min-h-11 flex-col justify-center py-2 text-sm hover:underline" href={record.href}>
                <span className="font-medium">{record.name}</span>
                <span className="text-xs text-muted-foreground">
                  {layers.find((layer) => layer.id === record.layer)?.label}
                  {!record.pin && <> · {t("map.noCoordinates", { defaultValue: "No coordinates available" })}</>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : !isLoading && !hasUnavailable && !hasDenied && resources.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {records.length > 0
            ? t("map.noVisibleRecords", { defaultValue: "Select a map layer to see its records." })
            : t("map.emptyRecords", { defaultValue: "There are no mappable records in the active company." })}
        </p>
      ) : null}
    </div>
  )

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader title={t("map.title")} secondaryAction={compositionSlot} />
      <OperationalPageComposition moduleId="map" title={t("map.title")} actionTarget={compositionTarget}>
        <CanvasWorkspace
          className="h-[calc(100dvh-14rem)] min-h-96"
          controlsLabel={t("map.controls", { defaultValue: "Map controls" })}
          controlsTitle={t("map.summary")}
          controls={controls}
          toolbar={
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{t("map.summary")}</span>
                {isLiveData ? (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                    title={t("map.liveDataHint")}
                  >
                    <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                    {t("common.live", { defaultValue: "Live" })}
                  </span>
                ) : null}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <MapLayerLegend
                  layers={layerOptions}
                  visibleLayers={visibleLayers}
                  onToggle={toggleLayer}
                />
              </div>
            </div>
          }
        >
          <div className="relative min-h-0 min-w-0 flex-1" data-testid="map-view">
            <MapView
              pins={pins}
              onPinClick={openPin}
              layers={layerOptions}
              visibleLayers={visibleLayers}
              defaultCenter={MAP_CENTER}
              defaultZoom={2}
              className="h-full w-full"
            />
          </div>
        </CanvasWorkspace>
      </OperationalPageComposition>
      {fleetAction && fleetFormConfig ? (
        <FormModal
          open
          onOpenChange={(open) => !open && setFleetAction(null)}
          config={fleetFormConfig}
          isPending={isFleetPending}
          submitError={vehicleError}
          onSubmit={handleFleetSubmit}
        />
      ) : null}
    </div>
  )
}
