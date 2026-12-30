"use client"

import { useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { cn } from "../lib/utils"
import { useWarehouse3DContext } from "./warehouse-3d-context"
import {
  isLowStockItem,
  type StockItem,
  type StorageSlot,
  type Zone,
} from "./types"

interface FloorBin {
  id: string
  zone: Zone
  slots: [StorageSlot, ...StorageSlot[]]
  lowStock: boolean
  estimated: boolean
}

function floorBins(
  zones: Zone[],
  slots: StorageSlot[],
  items: StockItem[],
  lowStockLocationIds?: ReadonlySet<string>,
) {
  const zonesById = new Map(zones.map((zone) => [zone.id, zone]))
  const itemsBySlot = new Map<string, StockItem[]>()
  for (const item of items) {
    const stock = itemsBySlot.get(item.slotId) ?? []
    stock.push(item)
    itemsBySlot.set(item.slotId, stock)
  }

  const bins = new Map<string, FloorBin>()
  for (const slot of slots) {
    const zone = zonesById.get(slot.zoneId)
    if (
      !zone ||
      !Number.isFinite(slot.position.x) ||
      !Number.isFinite(slot.position.z)
    )
      continue
    // Rack levels share one projection on the floor plan.
    const id = `${zone.id}:${slot.row}:${slot.column}`
    const existing = bins.get(id)
    const bin: FloorBin = existing ?? {
      id,
      zone,
      slots: [slot],
      lowStock: false,
      estimated: false,
    }
    if (existing) existing.slots.push(slot)
    bin.lowStock ||=
      Boolean(slot.locationId && lowStockLocationIds?.has(slot.locationId)) ||
      (itemsBySlot.get(slot.id) ?? []).some(isLowStockItem)
    bin.estimated ||= slot.positionEstimated === true
    bins.set(id, bin)
  }

  return { bins: [...bins.values()], itemsBySlot }
}

export function WarehouseFloorPlan({
  lowStockLocationIds,
}: {
  lowStockLocationIds?: ReadonlySet<string>
}) {
  const { t, i18n } = useTranslation()
  const {
    zones,
    slots,
    items,
    filteredItems,
    viewMode,
    selectedSlotId,
    selectedItemId,
    setSelectedSlot,
    setSelectedItem,
  } = useWarehouse3DContext()
  const layoutZones = useMemo(
    () =>
      zones.filter(
        ({ position, dimensions, columns, rows }) =>
          Number.isFinite(position.x) &&
          Number.isFinite(position.z) &&
          Number.isFinite(dimensions.width) &&
          dimensions.width > 0 &&
          Number.isFinite(dimensions.depth) &&
          dimensions.depth > 0 &&
          columns > 0 &&
          rows > 0,
      ),
    [zones],
  )
  const { bins, itemsBySlot } = useMemo(
    () => floorBins(layoutZones, slots, items, lowStockLocationIds),
    [layoutZones, slots, items, lowStockLocationIds],
  )
  const activeBin = bins.find((bin) =>
    bin.slots.some((slot) => slot.id === selectedSlotId),
  )
  const matchingSlots = new Set(filteredItems.map((item) => item.slotId))
  const visibleBins = bins.filter((bin) => {
    if (bin === activeBin) return true
    if (viewMode === "low-stock") return bin.lowStock
    if (viewMode === "empty-slots")
      return bin.slots.some((slot) => !slot.occupied)
    if (viewMode === "category")
      return bin.slots.some((slot) => matchingSlots.has(slot.id))
    return true
  })

  const binLabel = (bin: FloorBin) =>
    t("ui.stock3d.floorPlan.bin", {
      zone: bin.zone.name,
      row: bin.slots[0].row + 1,
      column: bin.slots[0].column + 1,
    })
  const formatQuantity = new Intl.NumberFormat(
    i18n.resolvedLanguage ?? i18n.language,
  )
  if (layoutZones.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {t("ui.stock3d.floorPlan.unavailable")}
      </p>
    )
  }

  const floorXs = [
    ...layoutZones.flatMap((zone) => [
      zone.position.x,
      zone.position.x + zone.dimensions.width,
    ]),
    ...bins.map((bin) => bin.slots[0].position.x),
  ]
  const floorZs = [
    ...layoutZones.flatMap((zone) => [
      zone.position.z,
      zone.position.z + zone.dimensions.depth,
    ]),
    ...bins.map((bin) => bin.slots[0].position.z),
  ]
  const minX = Math.min(...floorXs)
  const minZ = Math.min(...floorZs)
  const width = Math.max(...floorXs) - minX
  const depth = Math.max(...floorZs) - minZ

  return (
    <div
      className="min-h-0 flex-1 overflow-auto p-4"
      data-testid="warehouse-floor-plan"
    >
      {visibleBins.length === 0 && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {t("ui.stock3d.floorPlan.noBins")}
        </p>
      )}
      <div className="overflow-auto rounded-lg border bg-muted/40">
        <div className="min-w-[30rem] p-8">
          <div
            className="relative min-h-48"
            style={{ aspectRatio: width / depth }}
          >
            {layoutZones.map((zone) => (
              <div
                key={zone.id}
                aria-hidden="true"
                className="pointer-events-none absolute overflow-hidden rounded border border-border bg-background/70 p-1.5 text-xs font-medium text-muted-foreground"
                style={{
                  left: `${((zone.position.x - minX) / width) * 100}%`,
                  top: `${((zone.position.z - minZ) / depth) * 100}%`,
                  width: `${(zone.dimensions.width / width) * 100}%`,
                  height: `${(zone.dimensions.depth / depth) * 100}%`,
                }}
              >
                <span className="block truncate">{zone.name}</span>
              </div>
            ))}
            {visibleBins.map((bin) => {
              const slot = bin.slots[0]
              const label = [
                binLabel(bin),
                bin.lowStock ? t("ui.stock3d.lowStock") : "",
                bin.estimated ? t("ui.stock3d.floorPlan.estimated") : "",
              ]
                .filter(Boolean)
                .join(" · ")
              return (
                <button
                  key={bin.id}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={bin === activeBin}
                  className={cn(
                    "absolute flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    bin === activeBin &&
                      "z-10 ring-2 ring-ring ring-offset-2 ring-offset-background",
                  )}
                  style={{
                    left: `${((slot.position.x - minX) / width) * 100}%`,
                    top: `${((slot.position.z - minZ) / depth) * 100}%`,
                  }}
                  onClick={() =>
                    setSelectedSlot(bin === activeBin ? null : slot.id)
                  }
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-3 rounded-full ring-2 ring-background",
                      bin.lowStock ? "bg-destructive" : "bg-primary",
                    )}
                  />
                </button>
              )
            })}
          </div>
        </div>
      </div>
      {activeBin && (
        <section aria-label={binLabel(activeBin)} className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{binLabel(activeBin)}</h3>
            {activeBin.lowStock && (
              <span className="text-sm text-destructive">
                {t("ui.stock3d.lowStock")}
              </span>
            )}
            {activeBin.estimated && (
              <span className="text-sm text-muted-foreground">
                {t("ui.stock3d.floorPlan.estimated")}
              </span>
            )}
          </div>
          <ul className="divide-y rounded-lg border">
            {activeBin.slots.map((slot) => {
              const stock = itemsBySlot.get(slot.id) ?? []
              return (
                <li key={slot.id} className="space-y-2 p-3">
                  <p className="text-sm font-medium">
                    {slot.name ||
                      t("ui.stock3d.locationCoordinates", {
                        row: slot.row + 1,
                        column: slot.column + 1,
                        level: slot.level + 1,
                      })}
                  </p>
                  {stock.length > 0 ? (
                    stock.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        size="sm"
                        variant={
                          item.id === selectedItemId ? "secondary" : "outline"
                        }
                        className="h-auto min-h-8 max-w-full whitespace-normal text-start"
                        aria-pressed={item.id === selectedItemId}
                        onClick={() =>
                          setSelectedItem(
                            item.id === selectedItemId ? null : item.id,
                          )
                        }
                      >
                        {item.name} ·{" "}
                        {t("ui.stock3d.quantityWithValue", {
                          quantity: formatQuantity.format(item.quantity),
                        })}
                      </Button>
                    ))
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("ui.stock3d.emptySlot.title")}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
