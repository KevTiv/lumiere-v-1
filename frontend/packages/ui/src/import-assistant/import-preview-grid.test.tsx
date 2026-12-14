// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import { ImportPreviewGrid } from "./import-preview-grid"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(cleanup)

describe("ImportPreviewGrid", () => {
  it("renders preview rows and validation errors via ErpDataGrid with numeric alignment", () => {
    render(
      <ImportPreviewGrid
        viewportLabel="Preview import"
        preview={{
          rows: [
            { description: "Stainless steel pump housing", sale_price: 1234.5, code: "P-100" },
          ],
          validation_errors: [
            { row_index: 0, field: "sale_price", message: "Price looks unusually high", severity: "error" },
          ],
          total_rows: 1,
          valid_rows: 0,
        } as any}
      />,
    )

    expect(screen.getByRole("region", { name: "Preview import" })).toBeTruthy()
    const priceCell = screen.getByRole("cell", { name: "1234.5" })
    expect(priceCell.className).toContain("tabular-nums")
    expect(priceCell.className).toContain("text-right")
    expect(screen.getByText("Price looks unusually high")).toBeTruthy()
  })
})
