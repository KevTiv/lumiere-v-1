// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { ImportMenu } from "./import-menu"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(cleanup)

describe("ImportMenu", () => {
  it("renders nothing when no options are available", () => {
    const { container } = render(<ImportMenu options={[{ id: "a", label: "CSV" }]} />)
    expect(container.firstChild).toBeNull()
  })

  it("defers option execution until menu close and respects synchronous focus transfers", async () => {
    const externalInput = document.createElement("input")
    document.body.appendChild(externalInput)
    const onSelect = vi.fn(() => {
      externalInput.focus()
    })

    render(
      <ImportMenu
        options={[
          { id: "csv", label: "Import CSV", onSelect },
          { id: "disabled", label: "Unavailable" },
        ]}
      />,
    )

    fireEvent.keyDown(screen.getByRole("button", { name: "common.importMenu" }), { key: "Enter" })
    const item = await screen.findByRole("menuitem", { name: "Import CSV" })
    expect(screen.queryByRole("menuitem", { name: "Unavailable" })).toBeNull()
    fireEvent.click(item)

    await waitFor(() => expect(onSelect).toHaveBeenCalledOnce())
    expect(document.activeElement).toBe(externalInput)
    externalInput.remove()
  })
})
