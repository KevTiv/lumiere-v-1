import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MapPinHoverCard } from "../map-components/map-pin-hover-card"
import { ProductLineItems } from "./product-line-items"
import { SectionSidebar } from "./section-sidebar"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}))

afterEach(cleanup)

const items = [
  { id: 1n, proposalId: "1", productId: 3n, name: "Pump", quantity: 2, priceUnit: 600, discount: 0, notes: null, sequence: 10 },
] as never[]

function renderBoth(currencyCode?: string) {
  const noop = () => {}
  const { container } = render(
    <>
      <ProductLineItems items={items} currencyCode={currencyCode} products={[]} onUpdate={noop} onDelete={noop} />
      <SectionSidebar
        sections={[]}
        activeSectionId={null}
        sourceDocs={[]}
        lineItems={items}
        currencyCode={currencyCode}
        onSelectSection={noop}
        onAddSection={noop}
        onDeleteSection={noop}
        onAddSourceDoc={noop}
        onDeleteSourceDoc={noop}
      />
    </>,
  )
  return (container.textContent ?? "").replace(/\u00a0/g, " ")
}

describe("proposal money", () => {
  it("prints a EUR proposal in euros", () => {
    const text = renderBoth("EUR")
    expect(text).toMatch(/1,200\.00 EUR|EUR 1,200\.00|€1,200\.00/)
    expect(text).not.toMatch(/\$|USD/)
  })

  it("prints an RWF proposal in francs without invented cents", () => {
    const text = renderBoth("RWF")
    expect(text).toMatch(/1,200 RWF|RWF 1,200|RF 1,200/)
    expect(text).not.toMatch(/\$|USD|1,200\.00/)
  })

  it("says the currency is unavailable instead of showing dollars", () => {
    const text = renderBoth()
    expect(text).toContain("1,200.00 (currency unavailable)")
    expect(text).not.toMatch(/\$|USD/)
  })
})

describe("map card money", () => {
  const layer = { id: "w", label: "Warehouses", color: "teal", fields: [{ key: "stock_value", label: "Stock value", type: "currency" }] } as never
  const pin = { id: "1", label: "Kigali", data: { stock_value: 1200 } } as never

  it("labels the amount only with a currency it was given", () => {
    const { rerender } = render(<MapPinHoverCard pin={pin} layer={layer} />)
    expect(screen.getByText("1,200.00 (currency unavailable)")).toBeTruthy()
    rerender(<MapPinHoverCard pin={{ ...(pin as object), currencyCode: "RWF" } as never} layer={layer} />)
    expect(screen.getByText(/RWF|RF/)).toBeTruthy()
  })
})
