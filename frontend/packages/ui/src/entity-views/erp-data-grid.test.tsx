// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useRef, useState } from "react"
import { ErpDataGrid, type ErpGridColumn } from "./erp-data-grid"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (_k: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _k }),
}))

afterEach(cleanup)

type Row = { id: string; name: string; amount: string; date: string; description: string }

const columns: ErpGridColumn<Row>[] = [
  { id: "name", header: "Name", kind: "identity", pin: "left", sortable: true, render: (r) => r.name },
  { id: "description", header: "Description", kind: "description", textValue: (r) => r.description, render: (r) => r.description },
  { id: "date", header: "Date", kind: "date", render: (r) => r.date },
  { id: "amount", header: "Amount", kind: "money", sortable: true, render: (r) => r.amount },
]

const sampleRows: Row[] = [
  { id: "1", name: "INV-001", amount: "$1,250.00", date: "2026-01-10", description: "Annual maintenance" },
  { id: "2", name: "INV-002", amount: "$420.00", date: "2026-01-12", description: "Replacement parts" },
]

describe("ErpDataGrid", () => {
  it("applies typed column alignment, pinning, and optimistic pending state", () => {
    render(
      <ErpDataGrid
        rows={sampleRows}
        columns={columns}
        getRowId={(r) => r.id}
        viewportLabel="Invoices"
        pendingRowIds={new Set(["2"])}
      />,
    )

    const amountCell = screen.getByRole("cell", { name: "$1,250.00" })
    expect(amountCell.className).toContain("tabular-nums")
    expect(amountCell.className).toContain("text-right")
    expect(amountCell.className).toContain("whitespace-nowrap")

    const nameHeader = screen.getByRole("columnheader", { name: "Name" })
    expect(nameHeader.className).toContain("sticky")

    const pendingRow = screen.getByRole("row", { name: /INV-002/ })
    expect(pendingRow.getAttribute("data-pending")).toBe("true")
    expect(pendingRow.getAttribute("aria-busy")).toBe("true")
  })

  it("supports keyboard triage (ArrowDown, x to select, Enter to open, / to focus search) and bulk bar", () => {
    const onOpen = vi.fn()
    function Harness() {
      const [selected, setSelected] = useState<Set<string>>(new Set())
      const searchRef = useRef<HTMLInputElement>(null)
      return (
        <div>
          <input ref={searchRef} aria-label="Search invoices" />
          <ErpDataGrid
            rows={sampleRows}
            columns={columns}
            getRowId={(r) => r.id}
            viewportLabel="Invoices"
            selectable
            selectedIds={selected}
            onSelectionChange={setSelected}
            onRowOpen={onOpen}
            searchInputRef={searchRef}
            bulkActions={<button type="button">Approve selected</button>}
            data-testid="grid"
          />
        </div>
      )
    }

    render(<Harness />)
    const grid = screen.getByTestId("grid")

    fireEvent.keyDown(grid, { key: "ArrowDown" })
    fireEvent.keyDown(grid, { key: "x" })
    expect(screen.getByTestId("erp-grid-bulk-bar").textContent).toContain("1 selected")

    fireEvent.keyDown(grid, { key: "ArrowDown" })
    fireEvent.keyDown(grid, { key: "Enter" })
    expect(onOpen).toHaveBeenCalledWith(sampleRows[1])

    fireEvent.keyDown(grid, { key: "/" })
    expect(document.activeElement).toBe(screen.getByLabelText("Search invoices"))
  })

  it("virtualizes large datasets above threshold", () => {
    const manyRows: Row[] = Array.from({ length: 250 }, (_, idx) => ({
      id: String(idx + 1),
      name: `INV-${idx + 1}`,
      amount: "$10.00",
      date: "2026-01-01",
      description: `Row ${idx + 1}`,
    }))

    render(
      <ErpDataGrid
        rows={manyRows}
        columns={columns}
        getRowId={(r) => r.id}
        viewportLabel="Large ledger"
        virtualize
        data-testid="virtual-grid"
      />,
    )

    expect(screen.getByTestId("virtual-grid").getAttribute("data-virtualized")).toBe("true")
    expect(screen.getAllByRole("row").length).toBeLessThan(60)
  })
})
