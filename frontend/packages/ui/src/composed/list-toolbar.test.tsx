import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Input } from "../components/input"
import {
  ListToolbar,
  ListToolbarField,
  ListToolbarFields,
  ListToolbarSettings,
  ListToolbarSettingsTrigger,
} from "./list-toolbar"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (_key: string, options: { defaultValue: string }) => options.defaultValue }),
}))
afterEach(cleanup)

describe("shared list toolbar", () => {
  it("keeps primary filters labelled and preserves settings drafts while hiding the settings surface", () => {
    render(
      <ListToolbar>
        <ListToolbarFields
          search={
            <ListToolbarField label="Search">
              <Input defaultValue="Invoice" />
            </ListToolbarField>
          }
          settings={<ListToolbarSettingsTrigger />}
        />
        <ListToolbarSettings>
          <ListToolbarField label="View name">
            <Input defaultValue="Draft review" />
          </ListToolbarField>
        </ListToolbarSettings>
      </ListToolbar>,
    )
    expect(screen.getByRole("textbox", { name: "Search" }).getAttribute("value")).toBe("Invoice")
    expect(screen.queryByRole("textbox", { name: "View name" })).toBeNull()
    const trigger = screen.getByRole("button", { name: "View settings" })
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(trigger)
    expect(screen.getByRole("region", { name: "View settings" })).toBeTruthy()
    fireEvent.change(screen.getByRole("textbox", { name: "View name" }), { target: { value: "Unsubmitted name" } })
    fireEvent.click(trigger)
    expect(screen.queryByRole("textbox", { name: "View name" })).toBeNull()
    fireEvent.click(trigger)
    expect((screen.getByRole("textbox", { name: "View name" }) as HTMLInputElement).value).toBe("Unsubmitted name")
  })

  it("counts active filters and keeps the same fields when the panel closes", () => {
    const view = (pinned: boolean) => (
      <ListToolbar>
        <ListToolbarFields activeFilterCount={2} pinFilters={pinned} settings={<ListToolbarSettingsTrigger />}>
          <ListToolbarField label="Warehouse">
            <Input defaultValue="Central" />
          </ListToolbarField>
        </ListToolbarFields>
      </ListToolbar>
    )
    const { rerender } = render(view(false))
    const button = screen.getByTestId("list-filters-toggle")
    const field = screen.getByRole("textbox", { name: "Warehouse" })
    expect(button.textContent).toContain("2")
    expect(document.getElementById(button.getAttribute("aria-controls")!)?.contains(field)).toBe(true)
    fireEvent.click(button)
    expect(button.getAttribute("aria-expanded")).toBe("true")
    fireEvent.change(field, { target: { value: "East" } })
    fireEvent.click(button)
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(screen.getByDisplayValue("East")).toBe(field)
    rerender(view(true))
    expect(screen.queryByTestId("list-filters-toggle")).toBeNull()
    expect(screen.getByDisplayValue("East")).toBe(field)
  })

  it("renders scroll chevrons on overflowing leading strips and scrolls smoothly when clicked", () => {
    const scrollBy = vi.fn()
    render(
      <ListToolbar>
        <ListToolbarFields
          leading={
            <div role="group" aria-label="Status">
              <button type="button" data-slot="status-segment">All</button>
              <button type="button" data-slot="status-segment">Draft</button>
            </div>
          }
          search={<ListToolbarField label="Search"><Input /></ListToolbarField>}
        />
      </ListToolbar>,
    )
    const leading = document.querySelector('[data-slot="list-toolbar-leading"]') as HTMLElement
    const scroller = leading.firstElementChild as HTMLElement
    Object.defineProperty(scroller, "clientWidth", { value: 120, configurable: true })
    Object.defineProperty(scroller, "scrollWidth", { value: 360, configurable: true })
    Object.defineProperty(scroller, "scrollLeft", { value: 20, writable: true, configurable: true })
    scroller.scrollBy = scrollBy

    fireEvent.scroll(scroller)
    const left = screen.getByTestId("list-toolbar-scroll-left")
    const right = screen.getByTestId("list-toolbar-scroll-right")
    fireEvent.click(right)
    expect(scrollBy).toHaveBeenCalledWith({ left: 140, behavior: "smooth" })
    fireEvent.click(left)
    expect(scrollBy).toHaveBeenCalledWith({ left: -140, behavior: "smooth" })
  })

  it("marks the search wrapper with data-has-value for narrow icon collapse", () => {
    const { rerender } = render(
      <ListToolbar>
        <ListToolbarFields
          search={<ListToolbarField label="Search"><Input aria-label="Search records" value="" onChange={() => {}} /></ListToolbarField>}
        />
      </ListToolbar>,
    )
    const searchSlot = document.querySelector('[data-slot="list-toolbar-search"]') as HTMLElement
    expect(searchSlot.getAttribute("data-has-value")).toBe("false")

    rerender(
      <ListToolbar>
        <ListToolbarFields
          searchHasValue
          search={<ListToolbarField label="Search"><Input aria-label="Search records" value="INV-01" onChange={() => {}} /></ListToolbarField>}
        />
      </ListToolbar>,
    )
    expect(searchSlot.getAttribute("data-has-value")).toBe("true")
  })
})
