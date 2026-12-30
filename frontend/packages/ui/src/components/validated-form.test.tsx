import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Input } from "./input"
import { Label } from "./label"
import { ValidatedForm } from "./validated-form"

afterEach(cleanup)

function Example({ onSave }: { onSave: () => void }) {
  const [crop, setCrop] = useState("")
  return (
    <ValidatedForm data-testid="form" onSubmit={(event) => { event.preventDefault(); onSave() }}>
      <div>
        <Label htmlFor="name">Name</Label>
        <div className="relative"><Input id="name" required aria-describedby="hint" /><button type="button">Clear</button></div>
        <p id="hint">Hint</p>
      </div>
      <label>Birds<input type="number" min={1} step={1} defaultValue="1.5" /></label>
      <div>
        <Label htmlFor="crop">Crop</Label>
        <button id="crop" type="button" role="combobox" aria-expanded="false" aria-controls="none">{crop || "Choose"}</button>
        <input type="hidden" name="crop" data-required="" value={crop} />
      </div>
      <button type="button" onClick={() => setCrop("Maize")}>Pick maize</button>
      <Label htmlFor="note">Note</Label><Input id="note" />
      <button type="submit">Save</button>
    </ValidatedForm>
  )
}

describe("ValidatedForm", () => {
  it("shows every problem under its field, links it, and focuses the first", () => {
    const onSave = vi.fn()
    render(<Example onSave={onSave} />)
    const form = screen.getByTestId("form") as HTMLFormElement
    expect(form.noValidate).toBe(true)
    fireEvent.submit(form)

    expect(onSave).not.toHaveBeenCalled()
    const [name, birds, crop] = screen.getAllByRole("alert")
    expect(name!.textContent).toBe("This field is required")
    expect(birds!.textContent).toBe("Enter a whole number")
    expect(crop!.textContent).toBe("This field is required")
    const field = screen.getByLabelText("Name")
    expect(document.activeElement).toBe(field)
    expect(field.getAttribute("aria-invalid")).toBe("true")
    expect(field.getAttribute("aria-describedby")).toBe(`hint ${name!.id}`)
    // After the whole control and its button, before the hint.
    expect(field.parentElement!.nextElementSibling!.contains(name!)).toBe(true)
    expect(screen.getByLabelText("Birds").closest("label")!.contains(birds!)).toBe(false)
    expect(screen.getByRole("combobox").getAttribute("aria-invalid")).toBe("true")
  })

  it("clears a message as soon as its field is right, then saves", async () => {
    const onSave = vi.fn()
    render(<Example onSave={onSave} />)
    fireEvent.submit(screen.getByTestId("form"))
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "North house" } })
    expect(screen.getAllByRole("alert")).toHaveLength(2)
    expect(screen.getByLabelText("Name").getAttribute("aria-describedby")).toBe("hint")
    fireEvent.change(screen.getByLabelText("Birds"), { target: { value: "12" } })
    fireEvent.click(screen.getByRole("button", { name: "Pick maize" }))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    fireEvent.submit(screen.getByTestId("form"))
    expect(onSave).toHaveBeenCalledOnce()
  })

  it("marks required labels without changing their text", () => {
    render(<Example onSave={vi.fn()} />)
    const marked = (text: string) => screen.getByText(text).querySelector("[data-required-mark]") !== null
    expect(["Name", "Birds", "Crop", "Note"].map(marked)).toEqual([true, false, true, false])
  })
})
