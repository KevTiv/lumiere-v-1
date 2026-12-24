import { i18n } from "@lumiere/i18n"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { categoryRenamePreview } from "@/app/(modules)/inventory/category-rename-preview"
import { canPreviewLine, saleOrderLinePreview } from "@/app/(modules)/sales/sale-order-line-preview"

const t = i18n.getFixedT("en")
const scope = { organizationId: 7n, companyId: 3n }
const id = "9007199254740993"
afterEach(cleanup)

describe("category rename preview", () => {
  const selection = { id, name: "Farm supplies" }
  const category = { ...selection, ...scope }
  const input = { ...scope, selection, name: "  Feed supplies  ", categories: [category] }

  it("uses the exact selected category and trims the proposed name like the command", () => {
    render(categoryRenamePreview(t, { ...input, categories: [{ ...category, companyId: undefined }] }))
    const panel = screen.getByTestId("history-field-diff")
    expect(panel.textContent).toContain(id)
    expect(panel.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("Farm supplies")
    expect(panel.querySelector('[data-diff-mark="added"]')?.textContent).toMatch(/Feed supplies$/)
  })

  it("omits a blank or unchanged name and rejects stale, ambiguous or unavailable categories", () => {
    for (const patch of [
      { name: " " }, { name: " Farm supplies " }, { categories: [] },
      { categories: [category, category] }, { categories: [{ ...category, name: "Renamed" }] },
      { categories: [{ ...category, id: "9007199254740992" }] },
      { categories: [{ ...category, deletedAt: "now" }] },
      { organizationId: 81n }, { companyId: 4n },
    ]) expect(categoryRenamePreview(t, { ...input, ...patch })).toBeNull()
  })
})

describe("manual quotation edit preview", () => {
  const line = {
    ...scope, id, orderId: 17, currencyId: 4, productUomQty: 5, priceUnit: 1200.125, discount: 10,
  }
  const order = { ...scope, id: 17, state: "Draft", isLocked: false, currencyId: 4, pricelistId: 9 }
  const input = {
    ...scope, lineId: id, lines: [line], orders: [order], currencies: [{ id: 4, code: "RWF" }], locale: "en",
    edit: { quantity: 5, priceUnit: 1199, discount: 0 },
  }

  it("shows only the changed fields, keeping precision and a zero discount", () => {
    render(saleOrderLinePreview(t, input))
    const panel = screen.getByTestId("history-field-diff")
    expect(panel.querySelectorAll("dt")).toHaveLength(2)
    expect(panel.textContent).toContain("1,200.125 RWF")
    expect(panel.textContent).toContain("1,199 RWF")
    expect(panel.querySelectorAll('[data-diff-mark="added"]')[1]?.textContent).toContain("0%")
    expect(screen.getByText(/Pricelist #9/).textContent).toContain("Quantity 5")
    expect(screen.getByText(/Pricelist #9/).textContent).toContain(id)
    expect(screen.queryByText(/Press Enter/)).toBeNull()
  })

  it("reads sent quotations and SQL field names, without inferring a discount or subtotal", () => {
    const { container } = render(saleOrderLinePreview(t, {
      ...input, inline: true, edit: { priceUnit: 0 }, locale: "fr",
      orders: [{ ...order, state: "Sent" }], currencies: [{ id: 4, code: "rwf" }],
      lines: [{ id, order_id: 17, organization_id: 7, company_id: 3, product_uom_qty: 5, price_unit: 12.5, currency_id: 4, discount: 0 }],
    }))
    expect(container.textContent).toContain("12,5 RWF")
    expect(container.textContent).toContain("0 RWF")
    expect(container.textContent).not.toContain("Discount")
    expect(container.textContent).not.toContain("Subtotal")
    expect(screen.getByText(/Press Enter/)).toBeTruthy()
  })

  it("requires the order and line read grants and the reducer's order write grant", () => {
    expect(canPreviewLine(false, () => ({ allowed: true }))).toBe(false)
    expect(canPreviewLine(true, () => ({ allowed: true }))).toBe(true)
    for (const denied of ["sale_order:read", "sale_order_line:read", "sale_order:write"]) {
      expect(canPreviewLine(true, (resource, action) => ({ allowed: `${resource}:${action}` !== denied }))).toBe(false)
    }
  })

  it("refuses incomplete, ambiguous or stale context and invalid or unchanged edits", () => {
    for (const patch of [
      { lines: [] }, { lines: [line, line] }, { lineId: "9007199254740992" }, { orders: [order, order] },
      { orders: [{ ...order, state: "Sale" }] }, { orders: [{ ...order, isLocked: true }] },
      { lines: [{ ...line, orderId: 2 }] }, { lines: [{ ...line, currencyId: 5 }] },
      { lines: [{ ...line, priceUnit: null }] }, { lines: [{ ...line, discount: "" }] },
      { lines: [{ ...line, companyId: 8n }] }, { orders: [{ ...order, organizationId: 8n }] },
      { companyId: 8n }, { currencies: [] }, { edit: { discount: 101 } },
      { edit: { priceUnit: Number.NaN } }, { edit: { quantity: 0 } }, { edit: { discount: 10 } },
    ]) expect(saleOrderLinePreview(t, { ...input, ...patch })).toBeNull()
  })
})
