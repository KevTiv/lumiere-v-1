import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { Command, CommandDialog, CommandInput } from "./command"

afterEach(cleanup)

it("keeps the command palette name and description inside the active modal", async () => {
  render(<CommandDialog open title="Command Palette" description="Search Finance records"><p>Search controls</p></CommandDialog>)
  const dialog = await screen.findByRole("dialog", { name: "Command Palette", exact: true })
  expect(within(dialog).getByRole("heading", { name: "Command Palette" })).toBeTruthy()
  const descriptionId = dialog.getAttribute("aria-describedby")
  expect(descriptionId).toBeTruthy()
  const description = document.getElementById(descriptionId!)
  expect(dialog.contains(description)).toBe(true)
  expect(description?.textContent).toBe("Search Finance records")
})

it("focuses the search input when the command palette opens", async () => {
  render(
    <CommandDialog open>
      <Command label="Search commands">
        <CommandInput />
      </Command>
    </CommandDialog>,
  )

  const search = await screen.findByRole("combobox", { name: "Search commands" })
  await waitFor(() => expect(document.activeElement).toBe(search))
})
