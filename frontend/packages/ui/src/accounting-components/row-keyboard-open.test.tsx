import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ChartOfAccountsView } from "./chart-of-accounts-view"
import { ConsolidationWorkspace } from "./consolidation-workspace"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(cleanup)

// jsdom does not turn Enter into a click. A native, enabled, tabbable button does so in every
// browser; web/tests/rows-and-dialogs-ui.spec.ts presses the real keys.
function press(target: HTMLElement) {
  expect(target).toBeInstanceOf(HTMLButtonElement)
  expect(target.tabIndex).toBe(0)
  target.focus()
  expect(document.activeElement).toBe(target)
  fireEvent.click(target)
}

describe("table rows open by keyboard", () => {
  it("opens an account from its name button, once, and keeps the row and Edit separate", () => {
    const onAccountClick = vi.fn()
    const onEdit = vi.fn()
    render(
      <ChartOfAccountsView
        accounts={[{ id: 1, code: "1000", name: "Cash", internalGroup: "Asset", openingBalance: 0 }]}
        onAccountClick={onAccountClick}
        onEdit={onEdit}
      />,
    )
    const row = screen.getByRole("row", { name: /Cash/ })
    press(within(row).getByRole("button", { name: "Cash" }))
    expect(onAccountClick).toHaveBeenCalledOnce()

    fireEvent.click(within(row).getByText("1000"))
    expect(onAccountClick).toHaveBeenCalledTimes(2)

    const others = within(row).getAllByRole("button").filter((button) => button.textContent !== "Cash")
    expect(others).toHaveLength(1)
    fireEvent.click(others[0]!)
    expect(onEdit).toHaveBeenCalledOnce()
    expect(onAccountClick).toHaveBeenCalledTimes(2)
  })

  it("shows no button on an account that cannot be opened or edited", () => {
    render(<ChartOfAccountsView accounts={[{ id: 1, code: "1000", name: "Cash", internalGroup: "Asset", openingBalance: 0 }]} />)
    expect(within(screen.getByRole("row", { name: /Cash/ })).queryByRole("button")).toBeNull()
  })

  it("opens and closes a consolidation journal from its name button, and Process acts alone", () => {
    const noop = () => {}
    const onProcess = vi.fn()
    render(
      <ConsolidationWorkspace
        consolidationAccounts={[]}
        consolidationJournals={[{ id: 8n, name: "January", state: { tag: "Draft" } }]}
        eliminationEntries={[]}
        onCreateConsolidationAccount={noop}
        onUpdateConsolidationAccount={noop}
        onCreateConsolidationJournal={noop}
        onCreateEliminationEntry={noop}
        onProcessConsolidation={onProcess}
        onValidateConsolidation={noop}
        onCancelConsolidation={noop}
        onMatchEliminationEntries={noop}
        onUnmatchEliminationEntry={noop}
      />,
    )
    const name = screen.getByRole("button", { name: "January" })
    press(name)
    expect(name.getAttribute("aria-expanded")).toBe("true")
    press(name)
    expect(name.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(screen.getByRole("button", { name: "accounting.consolidation.journals.process" }))
    expect(onProcess).toHaveBeenCalledExactlyOnceWith(8n)
    expect(name.getAttribute("aria-expanded")).toBe("false")
  })
})
