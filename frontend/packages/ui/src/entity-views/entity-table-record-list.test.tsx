import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EntityTableConfig } from "../lib/entity-view-types"
import { RBACProvider } from "../lib/rbac-context"
import { listLocation, workspaceOwner } from "../lib/workspace-position"
import { commitRecordListFor, readRecordListContext } from "../lib/record-list-context"
import { EntityTable } from "./entity-table"

vi.mock("../components/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

const config: EntityTableConfig = {
  mode: "table",
  rowKey: "id",
  searchable: true,
  searchKeys: ["name"],
  columns: [
    {
      key: "name",
      label: "Name",
      sortable: true,
      render: (_v, row) => (
        <a href={`/purchasing/orders/${String(row.id)}`} onClick={(e) => e.preventDefault()}>
          {String(row.name)}
        </a>
      ),
    },
  ],
}

const rows = [
  { id: "1", name: "Charlie" },
  { id: "2", name: "Alpha" },
  { id: "3", name: "Bravo" },
]

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

describe("EntityTable record list context", () => {
  it("files the keys in the shown order when a record link is clicked", () => {
    render(
      <RBACProvider>
        <EntityTable config={config} data={rows} />
      </RBACProvider>,
    )
    fireEvent.click(screen.getByText("Name"))
    fireEvent.click(screen.getByText("Alpha"))
    expect(readRecordListContext("/purchasing/orders")).toEqual(["2", "3", "1"])
  })

  it("files only the rows the search leaves", () => {
    render(
      <RBACProvider>
        <EntityTable config={config} data={rows} />
      </RBACProvider>,
    )
    fireEvent.change(screen.getByLabelText("Search records"), { target: { value: "bravo" } })
    fireEvent.click(screen.getByText("Bravo"))
    expect(readRecordListContext("/purchasing/orders")).toEqual(["3"])
  })
})

describe("returning to a scoped queue", () => {
  const session = { identity: "user", connected: true, organizationId: 7, companyIds: [11, 12], activeCompanyId: 11 }
  const owner = workspaceOwner(session)!
  const location = listLocation(owner, "/sales", "orders", "kpi=7.11.deliveryRisk&listSort=name.asc", vi.fn())
  function list(data = rows, route = location, isLoading = false) {
    return <RBACProvider>
      <EntityTable config={config} data={data} listLocation={route} isLoading={isLoading} />
    </RBACProvider>
  }

  it("restores search and focus once the authorized rows have loaded, without checking any boxes", async () => {
    const initial = render(list())
    fireEvent.change(screen.getByLabelText("Search records"), { target: { value: "bravo" } })
    fireEvent.click(screen.getByText("Bravo"))
    initial.unmount()
    const returning = render(list([], location, true))
    expect((screen.getByLabelText("Search records") as HTMLInputElement).value).toBe("bravo")
    returning.rerender(list())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Bravo")))
    expect(screen.queryByText("Charlie")).toBeNull()
    expect(screen.queryByRole("checkbox", { checked: true })).toBeNull()
  })

  it("focuses the next live row in the sorted queue and explains a missing record", async () => {
    const initial = render(list())
    fireEvent.click(screen.getByText("Alpha"))
    initial.unmount()
    render(list(rows.filter(row => row.id !== "2")))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Bravo")))
    expect(screen.getByText("The previous record is no longer in this list.")).toBeTruthy()
  })

  it("restores paging, table offsets and row focus after opening a sheet with Enter", async () => {
    const data = Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), name: "Order " + String(i + 1).padStart(2, "0") + " products" }))
    const sheet = () => <RBACProvider>
      <EntityTable config={config} data={data} listLocation={location} onRowClick={() => undefined} />
    </RBACProvider>
    const first = render(sheet())
    fireEvent.click(screen.getByLabelText("Go to next page"))
    const row = screen.getByTestId("entity-row-40")
    const table = row.closest<HTMLElement>('[data-slot="table-container"]')!
    table.scrollLeft = 87
    table.scrollTop = 243
    fireEvent.keyDown(row, { key: "Enter" })
    expect(commitRecordListFor("/purchasing/orders/40")).toBe(true)
    first.unmount()
    render(sheet())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("entity-row-40")))
    const restored = screen.getByTestId("entity-row-40").closest<HTMLElement>('[data-slot="table-container"]')!
    expect(restored.scrollLeft).toBe(87)
    expect(restored.scrollTop).toBe(243)
    expect(screen.getByText("26-50 of 60 visible records")).toBeTruthy()
  })

  it("changes the URL sort through the list owner and follows subsequent route state", () => {
    const onSort = vi.fn()
    const table = render(list(rows, { ...location, onSort }))
    fireEvent.click(screen.getByText("Name"))
    expect(onSort).toHaveBeenCalledWith("name.desc")
    table.rerender(list(rows, { ...location, sort: "name.desc", onSort }))
    expect(screen.getAllByRole("link").map(node => node.textContent)).toEqual(["Charlie", "Bravo", "Alpha"])
  })

  it("rejects an inaccessible sort and cannot replay a search from another company or queue", () => {
    const initial = render(list())
    fireEvent.change(screen.getByLabelText("Search records"), { target: { value: "alpha" } })
    fireEvent.click(screen.getByText("Alpha"))
    initial.unmount()
    const otherQueue = render(list(rows, listLocation(owner, "/sales", "orders", "listSort=hidden.asc", vi.fn())))
    expect(screen.getAllByRole("link").map(node => node.textContent)).toEqual(["Bravo", "Alpha", "Charlie"])
    otherQueue.unmount()
    const switched = workspaceOwner({ ...session, activeCompanyId: 12 })
    expect(readRecordListContext("/purchasing/orders", undefined, Date.now(), switched)).toBeUndefined()
    const otherCompany = render(list(rows, { ...location, owner: switched! }))
    expect((screen.getByLabelText("Search records") as HTMLInputElement).value).toBe("")
    otherCompany.unmount()
    render(list())
    expect((screen.getByLabelText("Search records") as HTMLInputElement).value).toBe("")
    expect(workspaceOwner({ ...session, activeCompanyId: 13 })).toBeUndefined()
    expect(workspaceOwner(session, false)).toBeUndefined()
  })
})
