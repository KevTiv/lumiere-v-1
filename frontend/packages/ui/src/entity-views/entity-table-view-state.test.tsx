import { ListViewStoreContext, type ListViewStore, type ListSnapshot } from "../lib/list-view-sync"
import { WorkspaceViewContext } from "../lib/power-view"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { EntityTableConfig } from "../lib/entity-view-types"
import { RBACProvider } from "../lib/rbac-context"
import { EntityTable } from "./entity-table"

vi.mock("../components/select", () => ({
  Select: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectValue: () => null,
}))

vi.mock("../components/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

const LIST_VIEW_KEY = "test-orders-view-state"

const config: EntityTableConfig = {
  mode: "table",
  rowKey: "id",
  listViewKey: LIST_VIEW_KEY,
  columns: [
    { key: "id", label: "ID", defaultHidden: true },
    { key: "reference", label: "Reference" },
    { key: "status", label: "Status" },
  ],
  filters: [
    {
      key: "status",
      label: "Status",
      options: [
        { value: "draft", label: "Draft" },
        { value: "confirmed", label: "Confirmed" },
      ],
    },
  ],
}

const rows = [
  { id: "1", reference: "SO-001", status: "draft" },
  { id: "2", reference: "SO-002", status: "draft" },
  { id: "3", reference: "SO-003", status: "confirmed" },
]

function installLocalStorage(): void {
  const values = new Map<string, string>()
  const storage: Storage = {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  }
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage })
}

function renderTable() {
  return render(
    <RBACProvider>
      <EntityTable config={config} data={rows} />
    </RBACProvider>,
  )
}

describe("EntityTable saved view", () => {
  beforeEach(() => installLocalStorage())

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
  })

  it("starts shared tables from the company default and keeps link filters and permissions authoritative", async () => {
    const view = {name:"To review",search:"",filters:{status:"draft",private:"inaccessible"},hiddenColumns:["id","status","private"]}
    const snapshot:ListSnapshot = {
      actor:"alex", revision:"4", canSave:false, views:[view], targets:[],
      effective:{audience:"company", revision:"2", view},
    }
    const request = vi.fn(async () => snapshot)
    const store: ListViewStore = { scope:"alex:1:2",companyId:"2",organizationId:"1",supports:()=>true,request }
    const orders = (linked:boolean) => (
      <ListViewStoreContext.Provider value={store}>
        <WorkspaceViewContext.Provider value={{power:false,moduleId:"sales",tabId:"orders"}}>
          <RBACProvider>
            <EntityTable listId="orders" config={config} data={rows} initialFilters={linked ? {status:"confirmed"} : undefined}/>
          </RBACProvider>
        </WorkspaceViewContext.Provider>
      </ListViewStoreContext.Provider>
    )
    const mounted = render(orders(false))
    expect(await screen.findByText("SO-001")).toBeTruthy()
    expect(screen.queryByText("SO-003")).toBeNull()
    expect(screen.queryByRole("columnheader",{name:"Status"})).toBeNull()
    expect(request).toHaveBeenCalledWith("sales","orders",expect.any(AbortSignal),undefined)
    fireEvent.click(screen.getByRole("button",{name:"Columns",exact:true}))
    fireEvent.click(screen.getByText("Compact"))
    expect(screen.getByTestId("entity-table").getAttribute("data-density")).toBe("compact")
    fireEvent.click(screen.getByRole("button",{name:"Saved views"}))
    expect(screen.queryByPlaceholderText("View name")).toBeNull()
    expect(screen.queryByRole("button",{name:"Delete To review"})).toBeNull()
    expect(screen.queryByText(/inaccessible/)).toBeNull()
    fireEvent.click(screen.getByRole("button",{name:"Apply default"}))
    expect(screen.getByText("SO-002")).toBeTruthy()
    mounted.unmount()
    render(orders(true))
    expect(await screen.findByText("SO-003")).toBeTruthy()
    fireEvent.click(screen.getByRole("button",{name:"Saved views"}))
    fireEvent.click(screen.getByRole("button",{name:"To review"}))
    expect(screen.queryByText("SO-001")).toBeNull()
    expect(screen.getByText("SO-003")).toBeTruthy()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("uses the same Power tools for an orders table and protects the last column", async () => {
    const button = (name: string) => screen.getByRole("button", { name, exact: true })
    const mounted = render(
      <WorkspaceViewContext.Provider value={{
        power: true, listScope: "orders",
        presets: [{ label: "References", columns: ["reference"] }, { label: "Missing field", columns: ["private"] }],
      }}>
        <RBACProvider>
          <EntityTable config={config} data={rows} initialFilters={{ id: "1" }} />
        </RBACProvider>
      </WorkspaceViewContext.Provider>,
    )
    fireEvent.click(await screen.findByRole("button", { name: "Columns" }))
    expect(screen.queryByText("Missing field")).toBeNull()
    fireEvent.click(button("References"))
    expect(screen.getByRole("checkbox", { name: "Reference" }).getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(button("Saved views"))
    fireEvent.change(screen.getByPlaceholderText("View name"), { target: { value: "Orders" } })
    fireEvent.click(button("Save"))
    const savedKey = LIST_VIEW_KEY + ":saved-filters"
    expect(JSON.parse(window.localStorage.getItem(savedKey)!)).toEqual([
      { name: "Orders", filters: {}, search: "", hiddenColumns: ["id", "status"] },
    ])
    fireEvent.click(button("Columns"))
    fireEvent.click(button("All columns"))
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeTruthy()
    fireEvent.click(button("Saved views"))
    fireEvent.click(button("Orders"))
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull()
    fireEvent.click(button("Saved views"))
    fireEvent.click(button("Delete Orders"))
    fireEvent.click(button("Cancel"))
    expect(button("Orders")).toBeTruthy()
    fireEvent.click(button("Delete Orders"))
    fireEvent.click(button("Delete"))
    expect(JSON.parse(window.localStorage.getItem(savedKey)!)).toEqual([])
    mounted.unmount()
  })

  it("restores hidden columns from this browser's saved view", async () => {
    window.localStorage.setItem(
      `${LIST_VIEW_KEY}:view`,
      JSON.stringify({ hiddenColumns: ["reference"], groupBy: null }),
    )
    renderTable()

    expect(await screen.findByRole("columnheader", { name: "Status", exact: true })).toBeTruthy()
    expect(screen.getByRole("columnheader", { name: "ID", exact: true })).toBeTruthy()
    expect(screen.queryByRole("columnheader", { name: "Reference", exact: true })).toBeNull()
    expect(screen.queryByText("SO-001")).toBeNull()
  })

  it("applies the curated defaults to new lists and lets users show a secondary field", async () => {
    renderTable()
    expect(screen.queryByRole("columnheader", { name: "ID", exact: true })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "View settings", exact: true }))
    fireEvent.keyDown(screen.getByTestId("entity-columns"), { key: "Enter" })
    fireEvent.click(await screen.findByTestId("entity-column-toggle-id"))
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    expect(await screen.findByRole("columnheader", { name: "ID", exact: true })).toBeTruthy()
    expect(JSON.parse(window.localStorage.getItem(`${LIST_VIEW_KEY}:view`) ?? "{}").hiddenColumns).toEqual([])
  })

  it("groups rows with a header showing each group's total", async () => {
    window.localStorage.setItem(
      `${LIST_VIEW_KEY}:view`,
      JSON.stringify({ hiddenColumns: [], groupBy: "status" }),
    )
    renderTable()

    const headers = await screen.findAllByTestId("entity-group-row")
    expect(headers.map((row) => row.textContent)).toEqual(["Confirmed1", "Draft2"])
  })

  it("saves the current filters under a name and applies them again", async () => {
    window.localStorage.setItem(
      LIST_VIEW_KEY,
      JSON.stringify({ status: "draft" }),
    )
    renderTable()
    await screen.findByText("SO-001")
    expect(screen.queryByText("SO-003")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "View settings", exact: true }))
    fireEvent.click(screen.getByTestId("entity-saved-filters"))
    fireEvent.change(await screen.findByTestId("entity-saved-filter-name"), { target: { value: "Drafts" } })
    fireEvent.click(screen.getByTestId("entity-saved-filter-save"))

    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem(`${LIST_VIEW_KEY}:saved-filters`) ?? "[]")
      expect(stored).toEqual([{ name: "Drafts", search: "", filters: { status: "draft" } }])
    })
    expect(screen.getByTestId("entity-saved-filter-apply-Drafts")).toBeTruthy()
  })

  it("keeps a group together across pages and totals currency columns for the whole group", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: String(i + 1),
      reference: `SO-${i + 1}`,
      status: i % 2 === 0 ? "draft" : "confirmed",
      total: 10,
    }))
    window.localStorage.setItem(
      `${LIST_VIEW_KEY}:view`,
      JSON.stringify({ hiddenColumns: [], groupBy: "status" }),
    )
    render(
      <RBACProvider>
        <EntityTable
          config={{
            ...config,
            columns: [...config.columns, { key: "total", label: "Total", type: "currency", align: "right" }],
          }}
          data={many}
        />
      </RBACProvider>,
    )

    const headers = await screen.findAllByTestId("entity-group-row")
    // Groups run in value order: "confirmed" fills the first page before "draft" starts.
    expect(headers[0]?.textContent).toContain("Confirmed15")
    expect(screen.getAllByTestId("entity-group-sum-total")[0]?.textContent).toBe("150.00 (currency unavailable)")
  })
})
