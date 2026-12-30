import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { OptionSelect } from "./option-select"
import { chooseSelectValue, installSelectDomShims } from "./select-test-utils"

beforeAll(installSelectDomShims)
afterEach(cleanup)

describe("OptionSelect", () => {
  it("lets people choose an empty option and reports it as an empty value", () => {
    const onValueChange = vi.fn()
    render(
      <OptionSelect aria-label="Kind" value="a" onValueChange={onValueChange}>
        <option value="">All</option>
        <optgroup label="Letters"><option value="a">Letter A</option></optgroup>
      </OptionSelect>,
    )
    const trigger = screen.getByRole("combobox", { name: "Kind" })
    expect(trigger.textContent).toContain("Letter A")
    chooseSelectValue(trigger, "__empty__")
    expect(onValueChange).toHaveBeenCalledWith("")
  })

  it("uses the empty option of a required field as its placeholder", () => {
    render(
      <OptionSelect aria-label="Currency" value="" required>
        <option value="">Choose a currency</option>
        <option value="1">EUR</option>
      </OptionSelect>,
    )
    const trigger = screen.getByRole("combobox", { name: "Currency" })
    expect(trigger.textContent).toContain("Choose a currency")
    chooseSelectValue(trigger, "1")
    expect(screen.queryByRole("option", { name: "Choose a currency" })).toBeNull()
  })

  it("starts on the first option inside a form, like a native select", () => {
    render(<form data-testid="form"><OptionSelect name="reason"><option>price</option><option>stock</option></OptionSelect></form>)
    expect(new FormData(screen.getByTestId("form") as HTMLFormElement).get("reason")).toBe("price")
  })
})
