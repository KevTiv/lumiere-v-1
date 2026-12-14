import { legacyOrderFilterHref } from "@/app/(modules)/sales/sale-order-navigation"
import { i18n } from "@lumiere/i18n"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { parseModuleFilters } from "../lib/module-url-filters"
import { RBACProvider } from "../lib/rbac-context"
import { chooseSelectValue } from "../components/select-test-utils"
import { saleOrdersTableConfig, saleOrdersWithBoard } from "../lib/sales-entity-configs"
import { EntityTable } from "./entity-table"
import { EntityView } from "./entity-view"

const listViewKey = "test-sale-orders"
const rows = [
  { id: 1, reference: "SO-001", state: "Cancelled" },
  { id: 2, reference: "SO-002", state: "Sale" },
]

function orders(language: string, urlFilters: string[] = []) {
  const { view } = saleOrdersTableConfig(i18n.getFixedT(language))
  if (view.mode !== "table") throw new Error("Expected sale order list")
  const columns = view.columns.filter(({ key }) => ["reference", "state"].includes(key))
  return (
    <RBACProvider>
      <EntityTable
        config={{ ...view, listViewKey, columns }}
        data={rows}
        initialFilters={parseModuleFilters(urlFilters)}
      />
    </RBACProvider>
  )
}

afterEach(cleanup)

test("old and current route filters select the same order across locale changes", () => {
  const { rerender } = render(orders("en", ["state:Cancel"]))
  expect(screen.getByText("SO-001")).toBeTruthy()
  expect(screen.queryByText("SO-002")).toBeNull()
  rerender(orders("fr", ["state:Cancelled"]))
  expect(screen.getByText("SO-001")).toBeTruthy()
  expect(screen.queryByText("SO-002")).toBeNull()
  expect(screen.getAllByText(i18n.getFixedT("fr")("sales.salesOrders.states.Cancel")).length).toBeGreaterThan(0)
})

test("persisted legacy cancellation filters are read without changing saved values", async () => {
  const saved = JSON.stringify({ state: "Cancel" })
  window.localStorage.setItem(listViewKey, saved)
  render(orders("en"))
  await waitFor(() => expect(screen.queryByText("SO-002")).toBeNull())
  expect(screen.getByText("SO-001")).toBeTruthy()
  expect(window.localStorage.getItem(listViewKey)).toBe(saved)
})

test("direct state links upgrade without clobbering other filters or choosing translated labels", () => {
  expect(legacyOrderFilterHref("state=Cancel")).toBe("/sales?tab=orders&filter=state%3ACancelled")
  expect(legacyOrderFilterHref("tab=orders&state=Cancelled&filter=partner%3A1")).toBe(
    "/sales?tab=orders&filter=partner%3A1&filter=state%3ACancelled",
  )
  expect(legacyOrderFilterHref("tab=orders&state=Sale&filter=state%3ADraft")).toBe(
    "/sales?tab=orders&filter=state%3ADraft",
  )
  expect(legacyOrderFilterHref("tab=deliveries&state=Cancel")).toBeNull()
  expect(legacyOrderFilterHref("state=Annulé")).toBeNull()
  expect(legacyOrderFilterHref("state=Draft&state=Sale")).toBeNull()
})

test("a saved board layout honors linked state IDs and lets the user clear the route", async () => {
  const t = i18n.getFixedT("fr")
  const config = saleOrdersWithBoard(t, saleOrdersTableConfig(t))
  const clear = vi.fn()
  window.localStorage.setItem(`lumiere:entity-view-mode:${config.id}`, "board")
  const board = (initialFilters: Record<string, string>) => (
    <RBACProvider>
      <EntityView config={config} data={rows} initialFilters={initialFilters} onInitialFilterClear={clear} />
    </RBACProvider>
  )
  const { rerender } = render(board({ state: "Cancel" }))
  expect(await screen.findByTestId("entity-board-card-1")).toBeTruthy()
  expect(screen.queryByTestId("entity-board-card-2")).toBeNull()
  rerender(board({ state: "Sale" }))
  expect(screen.queryByTestId("entity-board-card-1")).toBeNull()
  expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
  chooseSelectValue(screen.getByTestId("entity-board-filter-state"), "__all__")
  expect(clear).toHaveBeenCalledWith("state")
  rerender(board({}))
  expect(screen.getByTestId("entity-board-card-1")).toBeTruthy()
  expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
})
