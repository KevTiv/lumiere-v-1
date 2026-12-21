import { i18n } from "@lumiere/i18n/config"
import { expensesTableConfig, expenseSheetsTableConfig } from "./expenses-entity-configs"
import type { TFunction } from "i18next"
import { describe, expect, it } from "vitest"
import {
  purchaseOrderLinesTableConfig,
  purchaseOrdersTableConfig,
  purchaseRequisitionsTableConfig,
  purchaseReturnsTableConfig,
  purchasingEntityConfigs,
} from "./purchasing-entity-configs"

const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as TFunction

describe("purchase returns table config", () => {
  it("exposes the purchase return as a searchable lifecycle list", () => {
    const config = purchaseReturnsTableConfig(t)

    expect(config.id).toBe("purchase-returns-table")
    expect(config.entityType).toBe("purchase_return")
    expect(config.view.mode).toBe("table")
    if (config.view.mode !== "table") throw new Error("expected table view")

    expect(config.view.searchKeys).toEqual(["name", "returnReason"])
    expect(config.view.filters?.[0]?.options?.map(({ value }) => value)).toEqual([
      "draft",
      "confirmed",
      "refunded",
    ])
    expect(config.view.columns.map(({ key }) => key)).toEqual([
      "name", "purchaseOrderId", "partnerId", "state", "returnReason", "pickingId", "creditMoveId", "createDate",
    ])
  })

  it("registers the returns list with the purchasing entity configs", () => {
    expect(purchasingEntityConfigs(t)["purchase-returns-table"]?.entityType).toBe("purchase_return")
  })
})

describe("purchasing and expense status filters", () => {
  it("uses the same IDs for badges, localized search and select options", () => {
    const fr = i18n.getFixedT("fr")
    for (const factory of [purchaseOrdersTableConfig, purchaseRequisitionsTableConfig, expensesTableConfig, expenseSheetsTableConfig]) {
      const { view } = factory(fr)
      if (view.mode !== "table") throw new Error("expected table view")
      const column = view.columns.find(({ key }) => key === "state")
      const options = view.filters?.find(({ key }) => key === "state")?.options
      expect(options?.length).toBeGreaterThan(0)
      for (const { value, label } of options ?? []) {
        expect(column?.badgeLabels?.[value]).toBe(label)
        expect(column?.searchValues?.(label)).toContain(value)
      }
    }
  })

  it("searches order lines in every supported language", () => {
    const { view } = purchaseOrderLinesTableConfig(t)
    if (view.mode !== "table") throw new Error("expected table view")
    expect(view.searchable).toBe(true)
    const state = view.columns.find(({ key }) => key === "state")
    expect(state?.searchValues?.("Confirmé")).toEqual(["Confirmed"])
  })

  it("preserves old saved PO filters without treating them as wire states", () => {
    const { view } = purchaseOrdersTableConfig(t)
    if (view.mode !== "table") throw new Error("expected table view")
    const state = view.filters?.find(({ key }) => key === "state")
    expect(state?.normalizeValue?.("Approved")).toBe("Purchase")
    expect(state?.normalizeValue?.("Cancel")).toBe("Cancelled")
    expect(state?.normalizeValue?.("Approuvé")).toBe("Approuvé")
    expect(state?.options?.map(({ value }) => value)).not.toContain("Approved")
  })
})
