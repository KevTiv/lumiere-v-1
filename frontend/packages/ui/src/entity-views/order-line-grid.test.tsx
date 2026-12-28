import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { OrderLineGrid, type LineGridProduct, type OrderLineGridProps } from "./order-line-grid"

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  if (typeof globalThis.PointerEvent === "undefined") {
    Object.defineProperty(globalThis, "PointerEvent", { value: MouseEvent, configurable: true })
  }
})

afterEach(cleanup)

const products: LineGridProduct[] = [
  { id: "10", label: "Steel Rod", uomId: "1", listPrice: 45 },
  { id: "11", label: "Bolt Pack", uomId: "2", listPrice: 12 },
  { id: "12", label: "Custom Service", uomId: undefined },
]

const uoms = [
  { value: "1", label: "Units" },
  { value: "2", label: "Boxes" },
]

const taxes = [
  { value: "", label: "No tax" },
  { value: "7", label: "Input VAT 18%", rate: 18 },
]

const purchaseLines = [
  {
    id: 2,
    sequence: 20,
    productId: 11,
    productUom: 2,
    name: "Bolt Pack",
    productQty: 5,
    priceUnit: 12,
    priceSubtotal: 60,
    priceTax: 10.8,
  },
  {
    id: 1,
    sequence: 10,
    productId: 10,
    productUom: 1,
    name: "Steel Rod",
    productQty: 2,
    priceUnit: 50,
    priceSubtotal: 100,
    priceTax: 18,
  },
]

function setup(overrides: Partial<OrderLineGridProps> = {}) {
  const props: OrderLineGridProps = {
    variant: "purchasing",
    lines: purchaseLines,
    products,
    uoms,
    taxes,
    currencyCode: "USD",
    editable: true,
    onUpdateLine: vi.fn(async () => {}),
    onCreateLine: vi.fn(async () => {}),
    onDeleteLine: vi.fn(async () => {}),
    ...overrides,
  }
  render(<OrderLineGrid {...props} />)
  return props
}

const text = (id: string) => screen.getByTestId(`purchase-order-lines-${id}`).textContent

describe("OrderLineGrid (purchasing variant)", () => {
  it("renders product, UoM, quantity, unit price, tax, subtotal, and order totals in entry order", () => {
    setup()

    const rows = screen.getAllByTestId(/^purchase-order-lines-row-/)
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "purchase-order-lines-row-1",
      "purchase-order-lines-row-2",
    ])
    expect(text("tax-1")).toBe("$18.00")
    expect(text("subtotal-1")).toBe("$100.00")
    expect(text("untaxed")).toBe("$160.00")
    expect(text("tax")).toBe("$28.80")
    expect(text("total")).toBe("$188.80")
  })

  it("respects zero-decimal currencies and shows currency unavailable when unknown", () => {
    setup({ currencyCode: "RWF" })
    expect(text("subtotal-1")).toBe("RWF\u00a0100")
    expect(text("untaxed")).toBe("RWF\u00a0160")
    expect((screen.getByTestId("purchase-order-lines-price-1") as HTMLInputElement).step).toBe("1")

    cleanup()
    setup({ currencyCode: undefined })
    expect(text("subtotal-1")).toBe("100.00 (currency unavailable)")
    expect(text("total")).toBe("188.80 (currency unavailable)")
  })

  it("updates quantity, price, and UoM inline and previews estimated totals", async () => {
    const { onUpdateLine } = setup()

    fireEvent.change(screen.getByTestId("purchase-order-lines-qty-1"), { target: { value: "4" } })
    expect(text("subtotal-1")).toBe("$200.00")
    expect(text("tax-1")).toBe("$36.00")
    expect(text("untaxed")).toBe("$260.00")
    expect(text("total")).toBe("$306.80")

    fireEvent.blur(screen.getByTestId("purchase-order-lines-qty-1"))
    await waitFor(() => expect(onUpdateLine).toHaveBeenCalledWith("1", { quantity: 4 }))

    fireEvent.click(screen.getByTestId("purchase-order-lines-uom-1"))
    fireEvent.click(await screen.findByRole("option", { name: "Boxes" }))
    await waitFor(() => expect(onUpdateLine).toHaveBeenCalledWith("1", { uomId: "2" }))
  })

  it("adds a purchase line with product default UoM, prefilled price, and optional tax", async () => {
    const { onCreateLine } = setup()

    fireEvent.click(screen.getByTestId("purchase-order-lines-add-product"))
    fireEvent.click(await screen.findByRole("option", { name: /Steel Rod/ }))

    expect((screen.getByTestId("purchase-order-lines-add-price") as HTMLInputElement).value).toBe("45")
    fireEvent.change(screen.getByTestId("purchase-order-lines-add-qty"), { target: { value: "3" } })
    fireEvent.click(screen.getByTestId("purchase-order-lines-add-tax"))
    fireEvent.click(await screen.findByRole("option", { name: /Input VAT 18%/ }))
    fireEvent.click(screen.getByTestId("purchase-order-lines-add-submit"))

    await waitFor(() =>
      expect(onCreateLine).toHaveBeenCalledWith({
        productId: "10",
        uomId: "1",
        quantity: 3,
        priceUnit: 45,
        discount: 0,
        taxId: "7",
      }),
    )
  })

  it("allows selecting a UoM explicitly when a product has no default UoM", async () => {
    const { onCreateLine } = setup()

    fireEvent.click(screen.getByTestId("purchase-order-lines-add-product"))
    fireEvent.click(await screen.findByRole("option", { name: /Custom Service/ }))

    const submit = screen.getByTestId("purchase-order-lines-add-submit") as HTMLButtonElement
    expect(submit.disabled).toBe(true)

    fireEvent.click(screen.getByTestId("purchase-order-lines-add-uom"))
    fireEvent.click(await screen.findByRole("option", { name: "Units" }))
    fireEvent.change(screen.getByTestId("purchase-order-lines-add-price"), { target: { value: "75" } })
    expect(submit.disabled).toBe(false)

    fireEvent.click(submit)
    await waitFor(() =>
      expect(onCreateLine).toHaveBeenCalledWith({
        productId: "12",
        uomId: "1",
        quantity: 1,
        priceUnit: 75,
        discount: 0,
      }),
    )
  })

  it("respects read-only and fine-grained permission flags", () => {
    setup({ editable: false })
    expect((screen.getByTestId("purchase-order-lines-qty-1") as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByTestId("purchase-order-lines-uom-1").textContent).toBe("Units")
    expect(screen.queryByTestId("purchase-order-lines-add")).toBeNull()
    expect(screen.queryByTestId("purchase-order-lines-delete-1")).toBeNull()

    cleanup()
    setup({ editable: true, canCreate: true, canUpdate: false, canDelete: false })
    expect((screen.getByTestId("purchase-order-lines-qty-1") as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByTestId("purchase-order-lines-add")).toBeTruthy()
    expect(screen.queryByTestId("purchase-order-lines-delete-1")).toBeNull()
  })

  it("removes a line after confirmation and surfaces row errors inline", async () => {
    const onDeleteLine = vi.fn(async () => Promise.reject(new Error("Cannot delete line")))
    setup({ onDeleteLine })

    fireEvent.click(screen.getByTestId("purchase-order-lines-delete-1"))
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }))

    expect((await screen.findByTestId("purchase-order-lines-error-1")).textContent).toBe("Cannot delete line")
  })
})
