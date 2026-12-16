import { i18n } from "@lumiere/i18n"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { fiscalYearsTableConfig } from "../lib/accounting-entity-configs"
import { withReadOnlyStateBoard } from "../lib/entity-state-board"
import { matchesSearch, prepareSearch } from "../lib/entity-table-engine"
import { RBACProvider } from "../lib/rbac-context"
import { saleOrdersTableConfig } from "../lib/sales-entity-configs"
import { EntityTable } from "./entity-table"
import { EntityView } from "./entity-view"

const t = i18n.getFixedT("en")
const orders = [
  { id: 1, reference: "SO-100", state: "Sale" },
  { id: 2, reference: "SO-200", state: "Cancelled" },
]
const years = [
  { id: 1, name: "FY-21", stateLabel: "Closed" },
  { id: 2, name: "FY-22", stateLabel: "Locked" },
  { id: 3, name: "FY-23", stateLabel: "Running" },
]

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

const search = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Search records" }), { target: { value } })

test("Sales accepts full multilingual labels and leaves ordinary reference search intact", () => {
  const { view } = saleOrdersTableConfig(t)
  if (view.mode !== "table") throw new Error("Missing order table")
  render(
    <RBACProvider>
      <EntityTable config={view} data={orders} />
    </RBACProvider>,
  )
  search(" CONFIRMÉ ")
  expect(screen.getByText("SO-100")).toBeTruthy()
  expect(screen.queryByText("SO-200")).toBeNull()
  search("Byahagaritswe")
  expect(screen.queryByText("SO-100")).toBeNull()
  expect(screen.getByText("SO-200")).toBeTruthy()
  search("not confirmed")
  expect(screen.queryByText("SO-100")).toBeNull()
  search("o-1")
  expect(screen.getByText("SO-100")).toBeTruthy()
})

test("ambiguous fiscal-year searches return both IDs, intersected with any explicit filter", () => {
  const { view } = fiscalYearsTableConfig(t)
  if (view.mode !== "table") throw new Error("Missing fiscal years")
  const table = (initialFilters?: Record<string, string>) => (
    <RBACProvider>
      <EntityTable config={view} data={years} initialFilters={initialFilters} />
    </RBACProvider>
  )
  const { rerender } = render(table())
  search("Byafunzwe")
  expect(screen.getByText("FY-21")).toBeTruthy()
  expect(screen.getByText("FY-22")).toBeTruthy()
  expect(screen.queryByText("FY-23")).toBeNull()
  rerender(table({ stateLabel: "Locked" }))
  expect(screen.queryByText("FY-21")).toBeNull()
  expect(screen.getByText("FY-22")).toBeTruthy()
  search("Clôturé")
  expect(screen.queryByText("FY-21")).toBeNull()
  expect(screen.queryByText("FY-22")).toBeNull()
})

test("read-only state boards apply the same search vocabulary", () => {
  const config = withReadOnlyStateBoard(t, saleOrdersTableConfig(t), {
    groupKey: "state",
    card: { titleKey: "reference" },
  })
  render(
    <RBACProvider>
      <EntityView config={config} data={orders} />
    </RBACProvider>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Board" }))
  fireEvent.change(screen.getByTestId("entity-board-search"), { target: { value: "Annulé" } })
  expect(screen.queryByTestId("entity-board-card-1")).toBeNull()
  expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
})

test("search resolves permitted columns once and matches only their own exact IDs", () => {
  const searchValues = vi.fn(() => ["Sale"])
  const query = prepareSearch([{ key: "state", searchValues }], "Confirmé")
  expect(matchesSearch({ state: { tag: "Sale" } }, [], query)).toBe(true)
  expect(matchesSearch({ state: "SaleOther" }, [], query)).toBe(false)
  expect(matchesSearch({ other: "Sale" }, [], query)).toBe(false)
  expect(matchesSearch({ state: "Sale" }, [], prepareSearch([], "Confirmé"))).toBe(false)
  expect(searchValues).toHaveBeenCalledTimes(1)
})
