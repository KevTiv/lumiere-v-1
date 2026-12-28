import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { RecordPicker, type RecordPickerOption } from "./record-picker"

beforeAll(() => {
  // cmdk and Base UI popovers use browser APIs jsdom lacks.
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

const options: RecordPickerOption[] = [
  { value: "1", label: "Acme Corp" },
  { value: "2", label: "Globex" },
  { value: "3", label: "Initech" },
  { value: "4", label: "Hooli", disabled: true },
]

function Harness({ initial = "", onChange = vi.fn() }: { initial?: string; onChange?: (value: string) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <RecordPicker
      value={value}
      onChange={(next) => {
        setValue(next)
        onChange(next)
      }}
      options={options}
      placeholder="Pick a partner"
      data-testid="partner"
    />
  )
}

const open = () => fireEvent.click(screen.getByTestId("partner"))

describe("RecordPicker", () => {
  it("keeps an empty record choice searchable and returns the empty value", async () => {
    const onChange = vi.fn()
    render(<RecordPicker value="1" onChange={onChange} options={[{ value: "", label: "No project" }, ...options]} data-testid="partner" />)
    open()
    fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: "No project" } })
    fireEvent.click(await screen.findByRole("option", { name: "No project", exact: true }))
    expect(onChange).toHaveBeenCalledWith("")
  })

  it("registers a caller-provided field id with its popup", async () => {
    render(<RecordPicker id="customer-field" value="" onChange={vi.fn()} options={options} data-testid="partner" />)
    open()
    const trigger = screen.getByTestId("partner")
    await screen.findByRole("listbox")
    await waitFor(() => {
      const popupId = trigger.getAttribute("aria-controls")
      expect(popupId).toBeTruthy()
      expect(document.getElementById(popupId!)?.contains(screen.getByRole("listbox"))).toBe(true)
    })
    expect(trigger.id).toBe("customer-field")
  })

  it("keeps the full long record label searchable and returns its exact id", async () => {
    const onChange = vi.fn()
    const label = `International customer ${"unbroken".repeat(30)}`
    const id = "90071992547409931"
    render(<RecordPicker value="" onChange={onChange} options={[{ value: id, label }]} data-testid="partner" />)
    open()
    fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: "International" } })
    const option = await screen.findByRole("option", { name: label })
    expect(option.textContent).toContain(label)
    expect(option.getAttribute("data-value")).toBe(id)
    fireEvent.click(option)
    expect(onChange).toHaveBeenCalledWith(id)
  })

  it("shows the placeholder until a record is chosen, then its name", async () => {
    render(<Harness />)
    expect(screen.getByTestId("partner").textContent).toContain("Pick a partner")

    open()
    fireEvent.click(await screen.findByRole("option", { name: /Globex/ }))

    await waitFor(() => expect(screen.getByTestId("partner").textContent).toContain("Globex"))
  })

  it("shows the name of the record already chosen", () => {
    render(<Harness initial="3" />)

    expect(screen.getByTestId("partner").textContent).toContain("Initech")
  })

  it("reports the chosen id and closes", async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    open()
    fireEvent.click(await screen.findByRole("option", { name: /Acme/ }))

    expect(onChange).toHaveBeenCalledWith("1")
    await waitFor(() => expect(screen.queryByRole("option", { name: /Globex/ })).toBeNull())
  })

  it("narrows the list as you type, by name or by id", async () => {
    render(<Harness />)
    open()
    const input = await screen.findByPlaceholderText("Search...")

    fireEvent.change(input, { target: { value: "glo" } })
    await waitFor(() => expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull())
    expect(screen.getByRole("option", { name: /Globex/ })).toBeTruthy()

    fireEvent.change(input, { target: { value: "#3" } })
    await waitFor(() => expect(screen.getByRole("option", { name: /Initech/ })).toBeTruthy())
    expect(screen.queryByRole("option", { name: /Globex/ })).toBeNull()
  })

  it("says so when nothing matches", async () => {
    render(<Harness />)
    open()

    fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: "zzz" } })

    expect(await screen.findByText("No matches")).toBeTruthy()
  })

  it("does not let a disabled record be chosen", async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    open()

    fireEvent.click(await screen.findByRole("option", { name: /Hooli/ }))

    expect(onChange).not.toHaveBeenCalled()
  })

  it("renders no create action when neither onCreateNew nor createHref is provided", async () => {
    render(<Harness />)
    open()
    await screen.findByPlaceholderText("Search...")
    expect(screen.queryByTestId("partner-create")).toBeNull()
  })

  it("shows an inline quick-create footer action even on 0 matches and forwards the typed query", async () => {
    const onCreateNew = vi.fn()
    render(
      <RecordPicker
        value=""
        onChange={vi.fn()}
        options={options}
        placeholder="Pick a customer"
        createLabel="Create customer"
        onCreateNew={onCreateNew}
        data-testid="customer"
      />,
    )
    fireEvent.click(screen.getByTestId("customer"))
    const input = await screen.findByPlaceholderText("Search...")
    fireEvent.change(input, { target: { value: "  New Horizon Ltd  " } })

    expect(await screen.findByText("No matches")).toBeTruthy()
    const createButton = screen.getByTestId("customer-create")
    expect(createButton.textContent).toContain('Create customer "New Horizon Ltd"')

    fireEvent.click(createButton)
    expect(onCreateNew).toHaveBeenCalledExactlyOnceWith("New Horizon Ltd")
    await waitFor(() => expect(screen.queryByTestId("customer-create")).toBeNull())

    // Query resets on reopen.
    fireEvent.click(screen.getByTestId("customer"))
    const reopenedCreate = await screen.findByTestId("customer-create")
    expect(reopenedCreate.textContent).toBe("Create customer")
    // Nothing to create until a name is typed.
    expect(reopenedCreate).toHaveProperty("disabled", true)
  })

  it("stays open and shows why a create failed", async () => {
    render(
      <RecordPicker
        value=""
        onChange={vi.fn()}
        options={options}
        createLabel="Create customer"
        onCreateNew={vi.fn().mockRejectedValue(new Error("You cannot create contacts"))}
        data-testid="customer"
      />,
    )
    fireEvent.click(screen.getByTestId("customer"))
    fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: "New Horizon" } })
    fireEvent.click(screen.getByTestId("customer-create"))

    expect((await screen.findByRole("alert")).textContent).toBe("You cannot create contacts")
    expect(screen.getByTestId("customer-create")).toBeTruthy()
  })

  it("falls back to a createHref link when onCreateNew is omitted", async () => {
    render(
      <RecordPicker
        value=""
        onChange={vi.fn()}
        options={options}
        placeholder="Pick a product"
        createLabel="Create product"
        createHref="/inventory?tab=products&create=1"
        data-testid="product"
      />,
    )
    fireEvent.click(screen.getByTestId("product"))
    fireEvent.change(await screen.findByPlaceholderText("Search..."), { target: { value: "zzz" } })

    expect(await screen.findByText("No matches")).toBeTruthy()
    const createLink = screen.getByRole("link", { name: "Create product" })
    expect(createLink.getAttribute("href")).toBe("/inventory?tab=products&create=1")
    // The order being edited must survive.
    expect(createLink.getAttribute("target")).toBe("_blank")
  })
})
