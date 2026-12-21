import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { FormalitySelect } from "@/app/(modules)/formalities/formality-select"
import { chooseSelectValue, installSelectDomShims } from "./select-test-utils"

beforeAll(installSelectDomShims)
afterEach(cleanup)

const people = [
  { value: "actor-id", label: "Preparer" },
  { value: "reviewer-id", label: "Reviewer" },
]
const form = () => document.querySelector("form")!
const value = (name: string) => new FormData(form()).get(name)

describe("formalities shared select", () => {
  it("keeps required form values and restores a selected ID after an authority refresh", () => {
    const choice = (options: typeof people) => (
      <form>
        <FormalitySelect label="Preparer" name="owner" required defaultValue="actor-id" options={options} />
        <FormalitySelect label="Independent reviewer" name="reviewer" required options={options} />
      </form>
    )
    const { rerender } = render(choice(people))
    expect(value("owner")).toBe("actor-id")
    expect(value("reviewer")).toBe("")
    chooseSelectValue(screen.getByRole("combobox", { name: "Independent reviewer" }), "reviewer-id")
    expect(value("reviewer")).toBe("reviewer-id")
    expect(screen.getByRole("combobox", { name: "Independent reviewer" }).getAttribute("aria-required")).toBe(
      "true",
    )

    rerender(choice([]))
    expect(value("owner")).toBe("")
    expect(value("reviewer")).toBe("")
    expect(form().checkValidity()).toBe(false)
    rerender(choice(people))
    expect(value("owner")).toBe("actor-id")
    expect(value("reviewer")).toBe("reviewer-id")
    expect(form().checkValidity()).toBe(true)
  })

  it("preserves optional empty values and only exposes current authorized choices", () => {
    const onValueChange = vi.fn()
    render(
      <form>
        <FormalitySelect
          label="Backup"
          name="backup"
          emptyLabel="Unassigned"
          options={[people[1]!]}
          onValueChange={onValueChange}
        />
      </form>,
    )
    const trigger = screen.getByRole("combobox", { name: "Backup" })
    expect(value("backup")).toBe("")
    chooseSelectValue(trigger, "reviewer-id")
    expect(value("backup")).toBe("reviewer-id")
    expect(onValueChange).toHaveBeenLastCalledWith("reviewer-id")
    chooseSelectValue(trigger, "__formalities_empty__")
    expect(value("backup")).toBe("")
    expect(onValueChange).toHaveBeenLastCalledWith("")
  })
})
