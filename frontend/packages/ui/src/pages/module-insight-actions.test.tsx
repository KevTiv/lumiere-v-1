import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { createBuiltinWidgetCatalog, createPageContentSection } from "../lib/page-composition"
import { ModuleInsightActions } from "./module-insight-actions"
import { PageComposition } from "./page-composition"
import { usePageCompositionActionSlot } from "./page-composition-host"
import type { DashboardWidget } from "../lib/dashboard-types"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))
vi.mock("./dashboard-widget-renderer", () => ({
  DashboardWidgetRenderer: ({ widget }: { widget: DashboardWidget }) =>
    widget.type === "custom" ? <widget.component data={widget.data} /> : null,
}))
afterEach(cleanup)

function Fixture({
  pinned = false,
  allowed = true,
  canEdit = false,
}: {
  pinned?: boolean
  allowed?: boolean
  canEdit?: boolean
}) {
  const [selection, setSelection] = useState(0)
  const { slot, target } = usePageCompositionActionSlot()
  const sections = allowed
    ? [
        createPageContentSection({
          id: "availability",
          title: "Availability",
          shortcut: "Check stock",
          onShortcut: () => setSelection((value) => value + 1),
          content: <p>Selected product {selection}</p>,
        }),
      ]
    : []
  const work = (
    <>
      <ModuleInsightActions target={target} sections={sections} />
      <p>Product catalog</p>
    </>
  )
  const catalog = createBuiltinWidgetCatalog([
    createPageContentSection({ id: "module-content", title: "Products", content: work }),
    ...sections,
  ])
  return (
    <>
      <header>{slot}</header>
      <PageComposition
        value={
          pinned
            ? [
                { id: "catalog", widgetId: "module-content", source: "builtin", width: 12 },
                { id: "placed", widgetId: "availability", source: "builtin", width: 6 },
              ]
            : null
        }
        defaultValue={[{ id: "catalog", widgetId: "module-content", source: "builtin", width: 12 }]}
        catalog={catalog}
        canEdit={canEdit}
        revision={null}
        onSave={async () => {}}
        actionTarget={target}
      >
        {work}
      </PageComposition>
    </>
  )
}

it("opens a current panel without customization rights and drops it on access loss", async () => {
  const { rerender } = render(<Fixture />)
  expect(screen.queryByText(/Selected product/)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Check stock" }))
  expect((await screen.findByRole("dialog")).textContent).toContain("Selected product 1")
  expect(screen.getAllByText("Product catalog")).toHaveLength(1)
  rerender(<Fixture allowed={false} />)
  expect(screen.queryByText(/Selected product/)).toBeNull()
  rerender(<Fixture />)
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("focuses an existing built-in placement without creating another instance or changing layout", async () => {
  render(<Fixture pinned canEdit />)
  const placed = screen.getByText("Selected product 0").closest<HTMLElement>("[data-placement-id]")!
  placed.scrollIntoView = vi.fn()
  fireEvent.click(screen.getByRole("button", { name: "Check stock" }))
  expect(screen.getAllByText(/Selected product/)).toHaveLength(1)
  expect(screen.getByText("Selected product 1").closest("[data-placement-id]")).toBe(placed)
  expect(document.activeElement).toBe(placed)
  expect(placed.scrollIntoView).toHaveBeenCalledOnce()
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Edit page" }))
  await waitFor(() => expect(screen.queryByTestId("insight-open-availability")).toBeNull())
})
