import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"

const csv = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock("../lib/export-csv", async (orig) => ({
  ...(await orig<typeof import("../lib/export-csv")>()),
  downloadCsv: csv.download,
}))
vi.mock("./entity-table", () => ({ EntityTable: () => <div data-testid="table" /> }))
vi.mock("../lib/rbac-context", () => ({ useRBAC: () => ({ checkPermission: () => true }) }))

import { EntityView, ListPivotSwitch, useScopedEntityTableConfig } from "./entity-view"
import { withReadOnlyStateBoard } from "../lib/entity-state-board"
import type { EntityTableConfig, EntityViewConfig } from "../lib/entity-view-types"
import { renderHook } from "@testing-library/react"

const t = ((key: string, o?: Record<string, unknown>) => {
  let text = (o?.defaultValue as string | undefined) ?? key
  for (const [k, v] of Object.entries(o ?? {})) text = text.replace(`{{${k}}}`, String(v))
  return text
}) as never

const table: EntityTableConfig = {
  mode: "table",
  rowKey: "id",
  searchable: true,
  searchKeys: ["reference"],
  filters: [
    {
      key: "kind",
      label: "Kind",
      type: "select",
      options: [
        { value: "A", label: "Kind A" },
        { value: "B", label: "Kind B" },
      ],
    },
    {
      key: "state",
      label: "State",
      type: "select",
      options: [
        { value: "Draft", label: "Draft" },
        { value: "Sale", label: "Confirmed" },
      ],
    },
  ],
  columns: [
    { key: "state", label: "State", type: "badge", badgeLabels: { Draft: "Draft", Sale: "Confirmed" } },
    { key: "amountTotal", label: "Total", type: "currency", currencyKey: "currencyCode" },
  ],
}
const config = withReadOnlyStateBoard(
  t,
  { id: "extras-test", title: "Orders", view: table } as EntityViewConfig,
  {
    groupKey: "state",
    card: { titleKey: "reference" },
    pivot: { groupKeys: ["state", "kind"], measureKeys: ["amountTotal"], currencyKey: "currencyCode" },
  },
)
const rows = [
  { id: 1, reference: "SO1", state: "Draft", kind: "A", amountTotal: 10, currencyCode: "EUR" },
  { id: 2, reference: "SO2", state: "Sale", kind: "B", amountTotal: 30, currencyCode: "EUR" },
  { id: 3, reference: "SO3", state: "Sale", kind: "A", amountTotal: 5, currencyCode: "EUR" },
]

beforeEach(() => {
  window.localStorage.clear()
  csv.download.mockClear()
})
afterEach(cleanup)

describe("board filters", () => {
  it("shows the table's select filters above the board and applies them to cards", () => {
    render(<EntityView config={config} data={rows} />)
    fireEvent.click(screen.getByRole("button", { name: "Board" }))
    expect(screen.getByTestId("entity-board-card-1")).toBeTruthy()
    chooseSelectValue(screen.getByTestId("entity-board-filter-kind"), "B")
    expect(screen.queryByTestId("entity-board-card-1")).toBeNull()
    expect(screen.queryByTestId("entity-board-card-3")).toBeNull()
    expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
    chooseSelectValue(screen.getByTestId("entity-board-filter-kind"), "__all__")
    expect(screen.getByTestId("entity-board-card-1")).toBeTruthy()
    expect(window.localStorage.getItem("lumiere:entity-view-mode:extras-test")).toBe("board")
  })
})

describe("currency formatting", () => {
  it("pivot totals use the single ISO currency of the rows", () => {
    render(<EntityView config={config} data={rows} />)
    fireEvent.click(screen.getByRole("button", { name: "Summary" }))
    expect(within(screen.getByTestId("entity-pivot-total")).getByText("€45.00")).toBeTruthy()
  })

  it.each([7, undefined, "USD"])("omits amounts when one row has currency %s", (currencyCode) => {
    const data = rows.map((row, index) => index === 0 ? { ...row, currencyCode } : row)
    render(<EntityView config={config} data={data} />)
    fireEvent.click(screen.getByRole("button", { name: "Summary" }))
    expect(screen.getByTestId("entity-pivot-currency-note").textContent).toContain("omitted")
    expect(screen.getByTestId("entity-pivot-total").textContent).toBe("Total3")
    expect(screen.queryByTestId("entity-pivot-chart")).toBeNull()
    fireEvent.click(screen.getByTestId("entity-pivot-export"))
    expect(String(csv.download.mock.calls[0]![1]).split("\r\n")).toEqual([
      "State,Count",
      "Draft,1",
      "Confirmed,2",
      "Total,3",
    ])
  })

  it("table currency cells render with the row's code", () => {
    const { result } = renderHook(() => useScopedEntityTableConfig(table))
    const column = result.current.columns.find((c) => c.key === "amountTotal")!
    const cell = (row: Record<string, unknown>) => column.render!(row.amountTotal, row)
    expect(cell({ amountTotal: 10, currencyCode: "GBP" })).toBe("£10.00")
    expect(cell({ amountTotal: 10, currencyCode: 3 })).toBe("10.00 (currency unavailable)")
  })
})

describe("pivot columns by and CSV", () => {
  it("keeps the correct cells when changing between split and combined summaries", () => {
    render(<EntityView config={config} data={rows} />)
    fireEvent.click(screen.getByRole("button", { name: "Summary" }))
    const cells = (id: string) => within(screen.getByTestId(id)).getAllByRole("cell").map((cell) => cell.textContent)
    const total = cells("entity-pivot-total")
    const draft = cells("entity-pivot-row-Draft")
    chooseSelectValue(screen.getByTestId("entity-pivot-columns"), "kind")
    expect(cells("entity-pivot-row-Draft")).toEqual([...draft, "—", "—", ...draft.slice(1)])
    expect(cells("entity-pivot-total")).toHaveLength(7)
    chooseSelectValue(screen.getByTestId("entity-pivot-columns"), "__none__")
    expect(cells("entity-pivot-row-Draft")).toEqual(draft)
    expect(cells("entity-pivot-total")).toEqual(total)
  })

  it("exports the pivot table as CSV", () => {
    render(<EntityView config={config} data={rows} />)
    fireEvent.click(screen.getByRole("button", { name: "Summary" }))
    fireEvent.click(screen.getByTestId("entity-pivot-export"))
    expect(csv.download).toHaveBeenCalledTimes(1)
    const [name, text] = csv.download.mock.calls[0]!
    expect(name).toBe("pivot-state")
    expect(String(text).split("\r\n")).toEqual([
      "State,Count,Total (EUR)",
      "Draft,1,10",
      "Confirmed,2,35",
      "Total,3,45",
    ])
  })

  it("remembers the columns-by choice in the mode's entry", () => {
    const { unmount } = render(<EntityView config={config} data={rows} />)
    fireEvent.click(screen.getByRole("button", { name: "Summary" }))
    chooseSelectValue(screen.getByTestId("entity-pivot-columns"), "kind")
    expect(JSON.parse(window.localStorage.getItem("lumiere:entity-view-mode:extras-test")!)).toEqual({
      mode: "pivot",
      columnKey: "kind",
    })
    unmount()
    render(<EntityView config={config} data={rows} />)
    expect(screen.getByTestId("entity-pivot-columns").textContent).toBe("Kind")
  })

  it("remembers it per list for custom list views too, and still reads plain mode entries", () => {
    window.localStorage.setItem("lumiere:entity-view-mode:list-x", "pivot")
    const pivot = config.view.mode === "table-or-board" ? config.view.pivot! : (undefined as never)
    const { unmount } = render(
      <ListPivotSwitch storageId="list-x" t={t} rows={rows} table={table} pivot={pivot}>
        <div />
      </ListPivotSwitch>,
    )
    chooseSelectValue(screen.getByTestId("entity-pivot-columns"), "kind")
    unmount()
    render(
      <ListPivotSwitch storageId="list-x" t={t} rows={rows} table={table} pivot={pivot}>
        <div />
      </ListPivotSwitch>,
    )
    expect(screen.getByTestId("entity-pivot-columns").textContent).toBe("Kind")
  })
})
