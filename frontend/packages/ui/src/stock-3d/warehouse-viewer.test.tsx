import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WarehouseViewer } from "./warehouse-viewer"
import { useWarehouse3DContext } from "./warehouse-3d-context"
import type { StorageSlot, Zone } from "./types"

vi.mock("@react-three/fiber", () => ({
  Canvas: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock("@react-three/drei", () => ({ Loader: () => null }))
vi.mock("./warehouse-scene", () => ({
  WarehouseScene: () => {
    const { selectedSlotId } = useWarehouse3DContext()
    return <span data-testid="scene-selected-slot">{selectedSlotId}</span>
  },
}))

afterEach(cleanup)

const zone: Zone = {
  id: "zone-1",
  warehouseId: "warehouse-1",
  name: "Receiving",
  type: "rack",
  position: { x: 0, y: 0, z: 0 },
  dimensions: { width: 10, height: 5, depth: 5 },
  rows: 1,
  columns: 2,
  levels: 2,
  color: "#000000",
}

const slot: StorageSlot = {
  id: "bin-1",
  zoneId: zone.id,
  locationId: "101",
  row: 0,
  column: 0,
  level: 0,
  position: { x: 2.5, y: 0, z: 2.5 },
  occupied: true,
  positionEstimated: true,
}

it("opens the plan on the requested location even when its slot ID differs", () => {
  render(<WarehouseViewer zones={[zone]} slots={[slot]} items={[]} initialFloorLocationId="101" />)
  expect(screen.queryByTestId("warehouse-3d-canvas")).toBeNull()
  expect(screen.getByRole("button", { name: /Receiving · Row 1/ }).getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: "3D" }))
  expect(screen.getByTestId("scene-selected-slot").textContent).toBe("bin-1")
})

it("keeps the selected bin across views and opens its authorized lot", () => {
  const openLot = vi.fn()
  render(
    <WarehouseViewer
      zones={[zone]}
      slots={[
        slot,
        { ...slot, id: "bin-2", locationId: "102", level: 1, occupied: false },
        {
          ...slot,
          id: "bin-3",
          locationId: "103",
          column: 1,
          position: { x: 7.5, y: 0, z: 2.5 },
          occupied: false,
        },
      ]}
      items={[
        {
          id: "quant-1",
          sku: "FL",
          name: "Flour",
          category: "food",
          quantity: 3,
          slotId: slot.id,
          zoneId: zone.id,
        },
      ]}
      lowStockLocationIds={new Set(["101", "103"])}
      getLotAction={(id) => (id === "quant-1" ? openLot : undefined)}
    />,
  )

  fireEvent.click(screen.getByRole("button", { name: "Floor plan" }))
  expect(
    screen.getAllByRole("button", { name: /Receiving · Row 1, column 1/ }),
  ).toHaveLength(1)
  expect(
    screen.getByRole("button", { name: /column 2 · Low Stock/ }),
  ).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", {
      name: /column 1 · Low Stock · Estimated placement/,
    }),
  )
  fireEvent.click(screen.getByRole("button", { name: /Flour · Qty: 3/ }))
  fireEvent.click(screen.getByRole("button", { name: "Open lot" }))
  expect(openLot).toHaveBeenCalledOnce()

  fireEvent.click(screen.getByRole("button", { name: "3D" }))
  expect(screen.getByTestId("scene-selected-slot").textContent).toBe(slot.id)
  fireEvent.click(screen.getByRole("button", { name: "Floor plan" }))
  expect(
    screen
      .getByRole("button", { name: /column 1 · Low Stock/ })
      .getAttribute("aria-pressed"),
  ).toBe("true")
})
