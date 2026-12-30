import type { TFunction } from "i18next"
import { expect, it } from "vitest"
import { opportunitiesTableConfig } from "./crm-entity-configs"

it("shows expected revenue once on the opportunity card", () => {
  const { view } = opportunitiesTableConfig(((key: string) => key) as TFunction)
  if (view.mode !== "table-or-board") throw new Error("Expected a board view")
  const { fields = [], footerFields = [] } = view.board.card
  const keys = [...fields, ...footerFields].map((field) => field.key)
  expect(keys.filter((key) => key === "expectedRevenue")).toHaveLength(1)
  expect(new Set(keys).size).toBe(keys.length)
})
