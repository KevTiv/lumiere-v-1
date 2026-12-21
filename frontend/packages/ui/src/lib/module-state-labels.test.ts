import { i18n } from "@lumiere/i18n/config"
import { describe, expect, it } from "vitest"
import { fleetInspectionsTableConfig, fleetVehiclesTableConfig } from "./fleet-entity-configs"
import { contractsTableConfig, leaveRequestsTableConfig, payslipsTableConfig } from "./hr-entity-configs"
import { accountPeriodsTableConfig, fixedAssetsTableConfig } from "./accounting-entity-configs"
import { helpdeskTicketsTableConfig } from "./helpdesk-entity-configs"
import { manufacturingOrdersTableConfig, workordersTableConfig } from "./manufacturing-entity-configs"
import { manufacturingOrderRowActionForm } from "./manufacturing-row-action-forms"
import { posOrdersTableConfig } from "./pos-entity-configs"
import { financialReportsTableConfig } from "./reports-entity-configs"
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
    expect(outcome?.searchValues?.("Attention requise")).toEqual(["attention_required"])
    expect(outcome?.searchValues?.("Attention required")).toEqual(["attention_required"])
    expect(outcome?.badgeLabels?.attention_required).toBe("Attention requise")
  })

  it("uses the same HR labels for filters, search and badges, including cancelled leave", () => {
    for (const create of [leaveRequestsTableConfig, contractsTableConfig, payslipsTableConfig]) {
      const { view } = create(t)
      if (view.mode !== "table") throw new Error("expected table view")
      const column = view.columns.find(({ key }) => key === "state")
      const options = view.filters?.find(({ key }) => key === "state")?.options
      expect(options).toContainEqual({ value: "Cancelled", label: "Annulé" })
      for (const { value, label } of options ?? []) {
        expect(column?.badgeLabels?.[value]).toBe(label)
        expect(column?.searchValues?.(label)).toContain(value)
      }
    }
  })

  it("matches localized filters, badges and search while preserving the report URL format", () => {
    for (const [create, value, label] of [
      [financialReportsTableConfig, "generated", "Généré"],
      [posOrdersTableConfig, "Paid", "Payé"],
      [manufacturingOrdersTableConfig, "Planned", "Planifié"],
    ] as const) {
      const { view } = create(t)
      if (view.mode !== "table") throw new Error("expected table view")
      const column = view.columns.find(({ key }) => key === "state")
      const filter = view.filters?.find(({ key }) => key === "state")
      expect(filter?.options).toContainEqual({ value, label })
      expect(column?.badgeLabels?.[value]).toBe(label)
      expect(column?.searchValues?.(label)).toEqual([value])
    }
  })

  it("keeps workorder, ledger and ticket filters aligned with their row projections", () => {
    for (const [create, key, value] of [
      [workordersTableConfig, "state", "Ready"],
      [accountPeriodsTableConfig, "stateLabel", "Open"],
      [fixedAssetsTableConfig, "state", "Running"],
      [fixedAssetsTableConfig, "state", "Removed"],
      [helpdeskTicketsTableConfig, "state", "OnHold"],
      [helpdeskTicketsTableConfig, "priority", "high"],
    ] as const) {
      const { view } = create(t)
      if (view.mode !== "table") throw new Error("expected table view")
      const column = view.columns.find((item) => item.key === key)
      const option = view.filters?.find((item) => item.key === key)?.options?.find((item) => item.value === value)
      if (!option) throw new Error("expected a registered filter option")
      expect(column?.badgeLabels?.[value]).toBe(option.label)
      expect(column?.searchValues?.(option.label)).toContain(value)
    }
  })

  it("shows manufacturing actions for IDs only and leaves unavailable states read-only", () => {
    const actions = (state: string) => {
      const form = manufacturingOrderRowActionForm(t, {
        state, recordId: "7", defaultProduceQty: 1, workcenterOptions: [],
      })
      const field = form.sections.flatMap(({ fields }) => fields).find(({ name }) => name === "moAction")
      if (field?.type !== "radio") throw new Error("expected order actions")
      return field.options.map(({ value }) => value)
    }
    expect(actions("Planned")).toContain("start")
    expect(actions("to_close")).toContain("finish")
    expect(actions("To Close")).toEqual(["check_availability"])
    expect(actions("Cancel")).not.toContain("cancel")
  })

  it("keeps the task board order independent of the legacy translation order", () => {
    expect(taskStateOptions(t).map(({ value }) => value)).toEqual([
      "InProgress", "ChangesRequested", "Approved", "Done", "Cancelled",
    ])
    expect(taskStateBadges(t).searchValues("Changes Requested")).toEqual(["ChangesRequested"])
  })
})
