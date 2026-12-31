import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EntityAction, EntityRowAction, EntityTableConfig } from "../lib/entity-view-types"
import { RBACProvider } from "../lib/rbac-context"
import { EntityTable } from "./entity-table"

// Base UI's checkbox reads `PointerEvent`, which jsdom does not provide.
if (typeof globalThis.PointerEvent === "undefined") {
  Object.defineProperty(globalThis, "PointerEvent", { value: MouseEvent, configurable: true })
}

const toast = vi.hoisted(() => ({ show: vi.fn() }))
vi.mock("../lib/workflow-toast", () => ({ showWorkflowToast: toast.show }))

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

const rows = [
  { id: "1", reference: "SO-001", state: "open" },
  { id: "2", reference: "SO-002", state: "open" },
  { id: "3", reference: "SO-003", state: "closed" },
]

function renderTable(actions: EntityAction[], options: Partial<EntityTableConfig> = {}) {
  const config: EntityTableConfig = {
    mode: "table",
    rowKey: "id",
    columns: [
      { key: "id", label: "ID" },
      { key: "reference", label: "Reference" },
    ],
    actions,
    ...options,
  }
  return render(
    <RBACProvider>
      <EntityTable config={config} data={rows} />
    </RBACProvider>,
  )
}

const selectRow = (id: string) => fireEvent.click(screen.getByTestId(`entity-select-row-${id}`))

afterEach(() => {
  cleanup()
  toast.show.mockReset()
})

describe("EntityTable selection", () => {
  it("withdraws a pending confirmation when the required grant is revoked", async () => {
    const onClick = vi.fn()
    const config: EntityTableConfig = {
      mode: "table", rowKey: "id", columns: [{ key: "reference", label: "Reference" }],
      actions: [{
        id: "archive", label: "Archive report", permission: {resource:"financial_report",action:"write"},
        confirm: {title:"Confirm archive", description:"Review reports", confirmLabel:"Continue", cancelLabel:"Cancel"}, onClick,
      }],
    }
    const view = (deny: boolean) => <RBACProvider useDefaultFixtures initialPolicies={deny ? [
      {id:"blocked", subject:"user-1", resource:"financial_report", action:"write", effect:"deny"}
    ] : []}><EntityTable config={config} data={rows} /></RBACProvider>
    const table = render(view(false))
    fireEvent.click(screen.getByRole("button", {name:"Archive report"}))
    await screen.findByText("Confirm archive")
    table.rerender(view(true))
    await waitFor(() => expect(screen.queryByText("Confirm archive")).toBeNull())
    expect(screen.queryByRole("button", {name:"Archive report"})).toBeNull()
    expect(onClick).not.toHaveBeenCalled()
  })

  it("only exposes one checked, filtered record to page shortcuts and clears it on unmount", () => {
    const changed = vi.fn()
    const table = renderTable([], {
      searchable: true,
      searchKeys: ["reference"],
      onSingleSelectionChange: changed,
    })
    selectRow("1")
    expect(changed).toHaveBeenLastCalledWith("1")
    selectRow("2")
    expect(changed).toHaveBeenLastCalledWith(null)
    selectRow("1")
    expect(changed).toHaveBeenLastCalledWith("2")
    const search = screen.getByRole("textbox")
    fireEvent.change(search, { target: { value: "SO-003" } })
    expect(changed).toHaveBeenLastCalledWith(null)
    fireEvent.change(search, { target: { value: "" } })
    expect(changed).toHaveBeenLastCalledWith("2")
    table.unmount()
    expect(changed).toHaveBeenLastCalledWith(null)
  })

  it("keeps grouped actions behind a menu and preserves confirmation", async () => {
    const onClick = vi.fn()
    renderTable([{
      id: "import", label: "Import products", toolbarGroup: { id: "imports", label: "Import" },
      confirm: { title: "Review import", description: "Review before continuing", confirmLabel: "Continue import", cancelLabel: "Cancel" },
      onClick,
    }])
    expect(screen.queryByRole("menuitem", { name: "Import products" })).toBeNull()
    fireEvent.keyDown(screen.getByTestId("entity-action-group-imports"), { key: "ArrowDown" })
    fireEvent.click(await screen.findByRole("menuitem", { name: "Import products" }))
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByText("Continue import"))
    await waitFor(() => expect(onClick).toHaveBeenCalledWith([]))
  })

  it("does not expose a toolbar group when every action is denied", () => {
    renderTable([{
      id: "restricted", label: "Restricted import", toolbarGroup: { id: "imports", label: "Import" },
      permission: { resource: "product", action: "create" }, onClick: vi.fn(),
    }])
    expect(screen.queryByTestId("entity-action-group-imports")).toBeNull()
  })

  it("ticks rows with checkboxes and can untick the last one", () => {
    renderTable([{ id: "close", label: "Close", requiresSelection: true, onClick: vi.fn() }])

    selectRow("1")
    expect(screen.getByText("1 selected")).toBeTruthy()

    selectRow("1")
    expect(screen.queryByText("1 selected")).toBeNull()
  })

  it("selects every row on the page from the header and clears the selection", () => {
    renderTable([{ id: "close", label: "Close", requiresSelection: true, onClick: vi.fn() }])

    fireEvent.click(screen.getByTestId("entity-select-all"))
    expect(screen.getByText("3 selected")).toBeTruthy()

    fireEvent.click(screen.getByTestId("entity-selection-clear"))
    expect(screen.queryByText("3 selected")).toBeNull()
  })

  it("has no checkbox column when no action works on a selection", () => {
    renderTable([{ id: "new", label: "New", onClick: vi.fn() }])

    expect(screen.queryByTestId("entity-select-all")).toBeNull()
  })

  it("disables single-row actions while several rows are selected", () => {
    const single = vi.fn()
    const multiple = vi.fn()
    renderTable([
      { id: "edit", label: "Edit", requiresSelection: true, onClick: single },
      { id: "bulk", label: "Close all", requiresSelection: true, selection: "multiple", onClick: multiple },
    ])

    selectRow("1")
    expect((screen.getByTestId("entity-action-edit") as HTMLButtonElement).disabled).toBe(false)

    selectRow("2")
    expect((screen.getByTestId("entity-action-edit") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("entity-action-bulk") as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByTestId("entity-action-bulk"))
    expect(multiple).toHaveBeenCalledWith([rows[0], rows[1]])
    expect(single).not.toHaveBeenCalled()
  })
})

describe("EntityTable action execution", () => {
  it("keeps the button pending until the action settles", async () => {
    let finish: () => void = () => {}
    const onClick = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    renderTable([{ id: "post", label: "Post", requiresSelection: true, onClick }])

    selectRow("1")
    fireEvent.click(screen.getByTestId("entity-action-post"))

    const button = screen.getByTestId("entity-action-post") as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute("aria-busy")).toBe("true")

    // A second click while pending does not start the action again.
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)

    finish()
    await waitFor(() =>
      expect((screen.getByTestId("entity-action-post") as HTMLButtonElement).disabled).toBe(false),
    )
  })

  it("reports a rejected action as an error toast and re-enables the button", async () => {
    const onClick = vi.fn(() => Promise.reject(new Error("Order is locked")))
    renderTable([{ id: "post", label: "Post", requiresSelection: true, onClick }])

    selectRow("1")
    fireEvent.click(screen.getByTestId("entity-action-post"))

    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith({
        kind: "error",
        title: "Post failed",
        description: "Order is locked",
      }),
    )
    expect((screen.getByTestId("entity-action-post") as HTMLButtonElement).disabled).toBe(false)
  })

  it("shows the success message only when the action resolves", async () => {
    renderTable([
      {
        id: "close",
        label: "Close",
        requiresSelection: true,
        successMessage: "Closed",
        onClick: vi.fn(async () => {}),
      },
    ])

    selectRow("1")
    fireEvent.click(screen.getByTestId("entity-action-close"))

    await waitFor(() => expect(toast.show).toHaveBeenCalledWith({ kind: "success", title: "Closed" }))
  })

  it("does not run a confirm-gated action until it is confirmed", async () => {
    const onClick = vi.fn(async () => {})
    renderTable([
      {
        id: "delete",
        label: "Delete",
        requiresSelection: true,
        confirm: { title: "Delete?", description: "Cannot be undone", confirmLabel: "Delete it", cancelLabel: "Keep" },
        onClick,
      },
    ])

    selectRow("1")
    fireEvent.click(screen.getByTestId("entity-action-delete"))
    expect(onClick).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByText("Delete it"))
    await waitFor(() => expect(onClick).toHaveBeenCalledWith([rows[0]]))
  })

  const confirm = { title: "Run rule?", description: "Checks stock", confirmLabel: "Confirm run", cancelLabel: "Cancel" }

  it.each(["resolves", "rejects"])("closes the toolbar confirmation and runs once when the action %s", async (outcome) => {
    const onClick = vi.fn(async () => {
      if (outcome === "rejects") throw new Error("Rule is not active")
    })
    renderTable([{ id: "run", label: "Run", requiresSelection: true, successMessage: "Ran", confirm, onClick }])

    selectRow("1")
    fireEvent.click(screen.getByTestId("entity-action-run"))
    const button = await screen.findByText("Confirm run")
    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => expect(screen.queryByTestId("entity-action-confirm")).toBeNull())
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith([rows[0]])
    expect(toast.show.mock.calls).toEqual([[
      outcome === "rejects"
        ? { kind: "error", title: "Run failed", description: "Rule is not active" }
        : { kind: "success", title: "Ran" },
    ]])
  })

  it.each(["resolves", "rejects"])("closes the row confirmation and runs once when the action %s", async (outcome) => {
    const onClick = vi.fn(async () => {
      if (outcome === "rejects") throw new Error("Rule is not active")
    })
    renderTable([], {
      rowActions: [{ id: "run", label: "Run", quickAction: true, successMessage: "Ran", confirm, onClick }],
    })

    fireEvent.click(screen.getByTestId("entity-row-quick-action-run-2"))
    const button = await screen.findByText("Confirm run")
    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => expect(screen.queryByTestId("entity-action-confirm")).toBeNull())
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith(rows[1])
    expect(toast.show.mock.calls).toEqual([[
      outcome === "rejects"
        ? { kind: "error", title: "Run failed", description: "Rule is not active" }
        : { kind: "success", title: "Ran" },
    ]])
  })

  it("disables an action whose isApplicable rejects the selection", () => {
    renderTable([
      {
        id: "reopen",
        label: "Reopen",
        requiresSelection: true,
        isApplicable: (selected) => selected.every((row) => row.state === "closed"),
        onClick: vi.fn(),
      },
    ])

    selectRow("1")
    expect((screen.getByTestId("entity-action-reopen") as HTMLButtonElement).disabled).toBe(true)

    selectRow("1")
    selectRow("3")
    expect((screen.getByTestId("entity-action-reopen") as HTMLButtonElement).disabled).toBe(false)
  })

  it("reveals an opt-in quickAction on row hover/focus and runs onClick without toggling row selection", async () => {
    const onApprove = vi.fn()
    const onDelete = vi.fn()
    const onRowClick = vi.fn()
    const rowActions: EntityRowAction[] = [
      {
        id: "approve",
        label: "Approve",
        quickAction: true,
        isApplicable: (row) => row.state === "open",
        onClick: onApprove,
      },
      {
        id: "delete",
        label: "Delete",
        quickAction: true,
        destructive: true,
        onClick: onDelete,
      },
    ]
    const config: EntityTableConfig = {
      mode: "table",
      rowKey: "id",
      columns: [
        { key: "id", label: "ID" },
        { key: "reference", label: "Reference" },
      ],
      actions: [{ id: "close", label: "Close", requiresSelection: true, onClick: vi.fn() }],
      rowActions,
    }
    render(
      <RBACProvider>
        <EntityTable config={config} data={rows} onRowClick={onRowClick} />
      </RBACProvider>,
    )

    const row1 = screen.getByTestId("entity-row-1")
    expect(row1.className).toContain("group/row")

    const quickBtn = screen.getByTestId("entity-row-quick-action-approve-1")
    expect(quickBtn.className).toContain("opacity-0")
    expect(quickBtn.className).toContain("group-hover/row:opacity-100")
    expect(quickBtn.className).toContain("group-focus-within/row:opacity-100")
    expect(quickBtn.className).toContain("pointer-coarse:opacity-100")

    // Inapplicable row ("closed") and destructive quickAction are not promoted.
    expect(screen.queryByTestId("entity-row-quick-action-approve-3")).toBeNull()
    expect(screen.queryByTestId("entity-row-quick-action-delete-1")).toBeNull()

    fireEvent.click(quickBtn)
    await waitFor(() => expect(onApprove).toHaveBeenCalledWith(rows[0]))
    expect(onRowClick).not.toHaveBeenCalled()
    expect(screen.queryByText("1 selected")).toBeNull()
  })
})
