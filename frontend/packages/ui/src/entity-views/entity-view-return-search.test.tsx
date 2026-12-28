import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { withReadOnlyStateBoard } from "../lib/entity-state-board"
import type { EntityTableConfig, EntityViewConfig } from "../lib/entity-view-types"
import { RBACProvider } from "../lib/rbac-context"
import { listLocation, workspaceOwner } from "../lib/workspace-position"
import { EntityView } from "./entity-view"

vi.mock("../components/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

const t = ((key: string, o?: Record<string, unknown>) =>
  (o?.defaultValue as string | undefined) ?? key) as never

const tableConfig: EntityTableConfig = {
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
        <a href={`/sales/orders/${String(row.id)}`} onClick={(e) => e.preventDefault()}>
          {String(row.name)}
        </a>
      ),
    },
    {
      key: "state",
      label: "State",
      type: "badge",
      badgeLabels: { Draft: "Draft", Sale: "Confirmed" },
    },
  ],
}

const hybridConfig = withReadOnlyStateBoard(
  t,
  { id: "hybrid-return-test", title: "Orders", view: tableConfig } as EntityViewConfig,
  {
    groupKey: "state",
    card: { titleKey: "name" },
  },
)

const rows = [
  { id: "1", name: "Charlie", state: "Draft" },
  { id: "2", name: "Alpha", state: "Sale" },
  { id: "3", name: "Bravo", state: "Sale" },
]

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
})
afterEach(cleanup)

describe("EntityView table-or-board return search persistence (#25)", () => {
  const session = { identity: "user", connected: true, organizationId: 7, companyIds: [11, 12], activeCompanyId: 11 }
  const owner = workspaceOwner(session)!
  const location = listLocation(owner, "/sales", "orders", "", vi.fn())

  it("preserves search and focus on return in table-or-board table mode", async () => {
    const initial = render(
      <RBACProvider>
        <EntityView config={hybridConfig} data={rows} listLocation={location} />
      </RBACProvider>,
    )
    fireEvent.change(screen.getByLabelText("Search records"), { target: { value: "bravo" } })
    fireEvent.click(screen.getByText("Bravo"))
    initial.unmount()

    render(
      <RBACProvider>
        <EntityView config={hybridConfig} data={rows} listLocation={location} />
      </RBACProvider>,
    )
    expect((screen.getByLabelText("Search records") as HTMLInputElement).value).toBe("bravo")
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Bravo")))
    expect(screen.queryByText("Charlie")).toBeNull()
  })

  it("preserves search on return in table-or-board board mode and isolates across companies", () => {
    const first = render(
      <RBACProvider>
        <EntityView config={hybridConfig} data={rows} listLocation={location} />
      </RBACProvider>,
    )
    fireEvent.click(screen.getByRole("button", { name: "Board" }))
    fireEvent.change(screen.getByTestId("entity-board-search"), { target: { value: "alpha" } })
    expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
    expect(screen.queryByTestId("entity-board-card-1")).toBeNull()
    first.unmount()

    // Returning to the same owner & route restores the board search.
    const returning = render(
      <RBACProvider>
        <EntityView config={hybridConfig} data={rows} listLocation={location} />
      </RBACProvider>,
    )
    expect((screen.getByTestId("entity-board-search") as HTMLInputElement).value).toBe("alpha")
    expect(screen.getByTestId("entity-board-card-2")).toBeTruthy()
    expect(screen.queryByTestId("entity-board-card-1")).toBeNull()
    returning.unmount()

    // Switching company must not replay the previous company's board search.
    const otherCompanyOwner = workspaceOwner({ ...session, activeCompanyId: 12 })!
    const otherCompanyLocation = listLocation(otherCompanyOwner, "/sales", "orders", "", vi.fn())
    render(
      <RBACProvider>
        <EntityView config={hybridConfig} data={rows} listLocation={otherCompanyLocation} />
      </RBACProvider>,
    )
    expect((screen.getByTestId("entity-board-search") as HTMLInputElement).value).toBe("")
    expect(screen.getByTestId("entity-board-card-1")).toBeTruthy()
  })
})
