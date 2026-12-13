import { i18n } from "@lumiere/i18n/config"
import { describe, expect, it } from "vitest"
import { fleetInspectionsTableConfig, fleetVehiclesTableConfig } from "./fleet-entity-configs"
import { contractsTableConfig, leaveRequestsTableConfig, payslipsTableConfig } from "./hr-entity-configs"
import { taskStateBadges, taskStateOptions } from "./project-task-state"

describe("localized states preserve each module's values", () => {
  const t = i18n.getFixedT("fr")

  it("searches Fleet by translated labels while keeping saved filters and inspection payloads", () => {
    const vehicles = fleetVehiclesTableConfig(t).view
    const inspections = fleetInspectionsTableConfig(t).view
    if (vehicles.mode !== "table" || inspections.mode !== "table") throw new Error("expected table views")
    const status = vehicles.columns.find(({ key }) => key === "status")
    expect(status?.badgeLabels?.idle).toBe("À l’arrêt")
    expect(status?.searchValues?.("En activité")).toEqual(["active"])
    expect(vehicles.filters?.[0]?.options?.map(({ value }) => value)).toEqual([
      "active", "idle", "maintenance", "offline",
    ])
    const outcome = inspections.columns.find(({ key }) => key === "outcome")
    expect(outcome?.searchValues?.("Attention required")).toEqual(["attention_required"])
    expect(outcome?.badgeLabels?.attention_required).toBe("Attention required")
  })

  it("uses the same HR labels for filters, search and badges, including cancelled leave", () => {
    for (const create of [leaveRequestsTableConfig, contractsTableConfig, payslipsTableConfig]) {
      const { view } = create(t)
      if (view.mode !== "table") throw new Error("expected table view")
      const column = view.columns.find(({ key }) => key === "state")
      const options = view.filters?.find(({ key }) => key === "state")?.options
      expect(options).toContainEqual({ value: "Cancelled", label: "Cancelled" })
      for (const { value, label } of options ?? []) {
        expect(column?.badgeLabels?.[value]).toBe(label)
        expect(column?.searchValues?.(label)).toContain(value)
      }
    }
  })

  it("keeps the task board order independent of the legacy translation order", () => {
    expect(taskStateOptions(t).map(({ value }) => value)).toEqual([
      "InProgress", "ChangesRequested", "Approved", "Done", "Cancelled",
    ])
    expect(taskStateBadges(t).searchValues("Changes Requested")).toEqual(["ChangesRequested"])
  })
})
