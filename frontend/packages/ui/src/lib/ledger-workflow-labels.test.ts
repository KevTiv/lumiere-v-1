import { i18n } from "@lumiere/i18n/config"
import { describe, expect, it } from "vitest"
import { accountingJournalEntriesTableConfig } from "./accounting-entity-configs"
import { matchesSearch, prepareSearch } from "./entity-table-engine"
import { workflowInstancesTableConfig, workflowVersionsTableConfig } from "./workflows-entity-configs"

describe("journal and workflow state labels", () => {
  const t = i18n.getFixedT("fr")

  it("keeps journal filters canonical and searches legacy rows in each source language", () => {
    const { view } = accountingJournalEntriesTableConfig(t)
    if (view.mode !== "table") throw new Error("expected table view")
    const states = view.filters?.find(({ key }) => key === "state")?.options
    expect(states?.map(({ value }) => value)).toEqual(["Draft", "Posted", "Cancelled"])
    expect(states?.[1]?.label).toBe("Comptabilisé")
    const column = view.columns.find(({ key }) => key === "state")
    expect(column?.badgeLabels?.posted).toBe(states?.[1]?.label)
    const query = prepareSearch(view.columns, "  IMEghairiwa ")
    expect(matchesSearch({ state: "cancel" }, [], query)).toBe(true)
    expect(matchesSearch({ state: "Cancelled" }, [], query)).toBe(true)
    expect(matchesSearch({ state: "Posted", other: "cancel" }, [], query)).toBe(false)
  })

  it("uses the same IDs for workflow filters, badges and search", () => {
    for (const create of [workflowInstancesTableConfig, workflowVersionsTableConfig]) {
      const { view } = create(t)
      if (view.mode !== "table") throw new Error("expected table view")
      const filter = view.filters?.[0]
      const column = view.columns.find(({ key }) => key === filter?.key)
      expect(filter?.options?.length).toBeGreaterThan(0)
      for (const { value, label } of filter?.options ?? []) {
        expect(column?.badgeLabels?.[value]).toBe(label)
        expect(column?.searchValues?.(label)).toEqual([value])
      }
      if (column?.key === "stateTag") {
        expect(column.searchValues?.("Exception")).toEqual(["Failed"])
        expect(column.searchValues?.("Complete")).toEqual(["Completed"])
        expect(column.searchValues?.("not completed")).toEqual([])
        expect(filter?.options?.map(({ value }) => value)).not.toContain("Exception")
      }
    }
  })
})
