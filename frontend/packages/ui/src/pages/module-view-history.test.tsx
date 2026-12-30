import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { TFunction } from "i18next"
import type { ModuleConfig } from "../lib/module-types"

const route = vi.hoisted(() => ({ query: "", push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: route.push, replace: route.replace }),
  useSearchParams: () => new URLSearchParams(route.query),
}))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ companyIds: [1] }) }))
vi.mock("@lumiere/query-hooks/ai-ui-context", () => ({ buildEntitySelection: vi.fn(), resolveAiEntityType: vi.fn() }))
vi.mock("@lumiere/query-hooks/erp-ai-selection-context", () => ({
  useErpAiSelectionReporter: () => null,
  useErpAiSelectionState: () => ({ selection: null }),
}))
vi.mock("../lib/rbac-context", () => ({
  useRBAC: () => ({ checkPermission: () => ({ allowed: true }), permissionsReady: true }),
}))
vi.mock("../entity-views/entity-view", () => ({
  EntityView: ({ data, initialFilters }: { data: Record<string, unknown>[]; initialFilters?: Record<string, string> }) => <div data-testid="history-table" data-filters={JSON.stringify(initialFilters)}>
    {data.map((row) => <span key={String(row.id)} data-testid="history-row">{String(row.id)}</span>)}
  </div>,
}))
vi.mock("../entity-views/entity-record-sheet", () => ({ EntityRecordSheet: () => null }))
vi.mock("../forms/form-modal", () => ({ FormModal: () => null }))
vi.mock("../forms/runtime-form-modal", () => ({ RuntimeFormModal: () => null }))
vi.mock("./dashboard-grid", () => ({ DashboardGrid: () => null }))
vi.mock("./dashboard-header", () => ({ DashboardHeader: () => null }))
vi.mock("../lib/export-dashboard-png", () => ({ exportDashboardToPng: vi.fn() }))

import { ModuleView } from "./module-view"
import { opportunitiesTableConfig } from "../lib/crm-entity-configs"

const config: ModuleConfig = {
  id: "sales", title: "Sales", defaultTab: "orders",
  tabs: [
    {
      id: "orders", label: "Orders", type: "entity",
      entityConfig: { view: { mode: "table", rowKey: "id", columns: [] } } as never,
      entityAltView: { label: "Board", tableLabel: "Table", content: <div>Unfiltered alternate board</div> },
    },
    {
      id: "customers", label: "Customers", type: "entity",
      entityConfig: { view: { mode: "table", rowKey: "id", columns: [] } } as never,
    },
  ],
}
const orders = [
  { id: "before", dateOrder: "2024-03-10T04:59:59.999Z", state: "open" },
  { id: "start", dateOrder: "2024-03-10T05:00:00.000Z", state: "open" },
  { id: "last", dateOrder: "2024-03-11T03:59:59.999Z", state: "closed" },
  { id: "end", dateOrder: "2024-03-11T04:00:00.000Z", state: "open" },
  { id: "undated", dateOrder: null, state: "open" },
]
const visibleIds = () => screen.queryAllByTestId("history-row").map((row) => row.textContent)

beforeAll(() => { Element.prototype.scrollIntoView ??= vi.fn() })
beforeEach(() => {
  window.sessionStorage.clear()
  route.query = "tab=orders&period=custom:2024-03-10:2024-03-10&periodTimeZone=America%2FNew_York&filter=currencyId%3A1&filter=companyId%3A7"
  route.push.mockReset()
  route.replace.mockReset()
})
afterEach(cleanup)

describe("ModuleView history drilldown", () => {
  it("filters the admitted list in the linked zone before applying a KPI predicate", () => {
    const matches = vi.fn((row: Record<string, unknown>) => row.state === "open")
    render(<ModuleView config={config} data={{ orders }} kpiStrips={{ orders: {
      tiles: [{ key: "open", label: "Open", value: 4, matches }],
    } }} />)
    expect(visibleIds()).toEqual(["start", "last"])
    expect(screen.queryByText("Unfiltered alternate board")).toBeNull()
    expect(screen.getByTestId("module-history-filter").textContent).toContain("2024-03-10")
    expect(screen.getByTestId("module-history-filter").textContent).toContain("America/New_York")
    expect(JSON.parse(screen.getByTestId("history-table").getAttribute("data-filters")!)).toEqual({ currencyId: "1", companyId: "7" })
    fireEvent.click(screen.getByTestId("kpi-tile-open"))
    expect(visibleIds()).toEqual(["start"])
    expect(matches.mock.calls.map(([row]) => row.id)).toEqual(["start", "last"])
  })

  it("restores a controlled list filter and hands clearing back to the route", () => {
    const onChange = vi.fn()
    const view = (key: string | null) => (
      <ModuleView config={config} data={{ orders }} kpiStrips={{ orders: {
        tiles: [{ key: "open", label: "Open", value: 1, matches: (row) => row.state === "open" }],
        selection: { key, onChange },
      } }} />
    )
    const { rerender } = render(view("open"))
    expect(visibleIds()).toEqual(["start"])
    fireEvent.click(screen.getByTestId("kpi-tile-open"))
    expect(onChange).toHaveBeenCalledWith(null)
    rerender(view(null))
    expect(visibleIds()).toEqual(["start", "last"])
    fireEvent.click(screen.getByTestId("kpi-tile-open"))
    expect(onChange).toHaveBeenLastCalledWith("open")
    rerender(view("lost-access"))
    expect(visibleIds()).toEqual(["start", "last"])
  })

  it("makes invalid links visible and clears only date controls while retaining other filters", () => {
    route.query = "tab=orders&period=custom:2025-01-01:2024-01-01&periodTimeZone=UTC&filter=currencyId%3A1&filter=companyId%3A7&search=keep"
    render(<ModuleView config={config} data={{ orders }} />)
    expect(visibleIds()).toEqual([])
    expect(screen.getByRole("alert").textContent).toContain("invalid date range")
    fireEvent.click(screen.getByRole("button", { name: "Clear date range" }))
    expect(route.replace).toHaveBeenCalledOnce()
    const next = new URL(route.replace.mock.calls[0]![0], "https://example.test")
    expect(next.searchParams.get("period")).toBeNull()
    expect(next.searchParams.get("periodTimeZone")).toBeNull()
    expect(next.searchParams.get("tab")).toBe("orders")
    expect(next.searchParams.getAll("filter")).toEqual(["currencyId:1", "companyId:7"])
    expect(next.searchParams.get("search")).toBe("keep")
  })

  it("exposes date navigation for other modules using their configured date column", () => {
    route.query = "tab=entries&period=custom:1990-01-01:1990-12-31"
    const accounting: ModuleConfig = { id: "accounting", title: "Accounting", defaultTab: "entries", tabs: [{
      id: "entries", label: "Entries", type: "entity",
      entityConfig: { id: "entries", title: "Entries", view: { mode: "table", columns: [{ key: "date", label: "Accounting date", type: "relative-date" }] } },
    }] }
    render(<ModuleView config={accounting} data={{ entries: [{ id: "old", date: "1990-06-01" }, { id: "new", date: "2026-06-01" }] }} />)
    expect(visibleIds()).toEqual(["old"])
    expect(screen.getByRole("combobox", { name: "Date range" })).toBeTruthy()
    expect(screen.getByText("Accounting date")).toBeTruthy()
  })

  it("does not apply a business date from another tab to the active collection", () => {
    route.query = "tab=customers&period=custom:2024-03-10:2024-03-10&periodTimeZone=UTC"
    render(<ModuleView config={config} data={{ customers: [{ id: "customer", dateOrder: null }] }} />)
    expect(visibleIds()).toEqual(["customer"])
    expect(screen.queryByTestId("module-history-filter")).toBeNull()
  })

  it("restores module-scoped period from sessionStorage when URL has no period param without overriding URL params", () => {
    window.sessionStorage.setItem("lumiere:workspace-period:sales", "custom:2024-03-10:2024-03-10")
    route.query = "tab=orders"
    const view = render(<ModuleView config={config} data={{ orders }} />)
    expect(visibleIds()).toEqual(["before", "start"])
    expect(screen.getByTestId("module-history-filter").textContent).toContain("2024-03-10")

    // URL param always takes precedence over sessionStorage
    window.sessionStorage.setItem("lumiere:workspace-period:sales", "custom:2020-01-01:2020-01-31")
    route.query = "tab=orders&period=custom:2024-03-10:2024-03-10&periodTimeZone=America%2FNew_York"
    view.rerender(<ModuleView config={config} data={{ orders }} />)
    expect(visibleIds()).toEqual(["start", "last"])
  })

  it("does not carry a date range from one module to another", () => {
    window.sessionStorage.setItem("lumiere:workspace-period:sales", "custom:1990-01-01:1990-12-31")
    window.sessionStorage.setItem("lumiere:workspace-period", "custom:1990-01-01:1990-12-31")
    route.query = "tab=entries"
    const accounting: ModuleConfig = {
      id: "accounting",
      title: "Accounting",
      defaultTab: "entries",
      tabs: [{
        id: "entries",
        label: "Entries",
        type: "entity",
        entityConfig: {
          id: "entries",
          title: "Entries",
          view: { mode: "table", columns: [{ key: "date", label: "Accounting date", type: "relative-date" }] },
        },
      }],
    }
    render(
      <ModuleView
        config={accounting}
        data={{ entries: [{ id: "old", date: "1990-06-01" }, { id: "new", date: "2026-06-01" }] }}
      />,
    )
    expect(visibleIds()).toEqual(["old", "new"])
    expect(screen.queryByTestId("module-history-filter")).toBeNull()
  })

  it("shows empty-period recovery actions when records exist outside the active date window", () => {
    route.query = "tab=orders&period=custom:2024-04-01:2024-04-30&periodTimeZone=UTC"
    render(<ModuleView config={config} data={{ orders }} />)
    expect(visibleIds()).toEqual([])
    const banner = screen.getByTestId("module-history-empty-period")
    expect(banner.textContent).toContain("No records in this period")

    fireEvent.click(within(banner).getByRole("button", { name: "Previous period" }))
    expect(route.replace).toHaveBeenCalledTimes(1)
    const prevUrl = new URL(route.replace.mock.calls[0]![0], "https://example.test")
    expect(prevUrl.searchParams.get("period")).toBe("custom:2024-03-01:2024-03-31")

    fireEvent.click(within(banner).getByRole("button", { name: "Show all time" }))
    expect(route.replace).toHaveBeenCalledTimes(2)
    const allUrl = new URL(route.replace.mock.calls[1]![0], "https://example.test")
    expect(allUrl.searchParams.get("period")).toBe("all")
  })

  it("labels the CRM creation date that no opportunity column shows", () => {
    route.query = "tab=opportunities"
    const opportunities: ModuleConfig = {
      id: "crm", title: "CRM", defaultTab: "opportunities",
      tabs: [{
        id: "opportunities", label: "Opportunities", type: "entity",
        entityConfig: opportunitiesTableConfig(((key: string) => key) as TFunction),
      }],
    }
    render(<ModuleView config={opportunities} data={{ opportunities: [] }} />)
    expect(screen.queryByText("createdAt")).toBeNull()
    expect(screen.getByText("Created")).toBeTruthy()
  })
})
