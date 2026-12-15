import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"
import { ChatHistoryPanel, type ChatHistoryPanelProps } from "./chat-history-panel"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(cleanup)

function fixture(overrides: Partial<ChatHistoryPanelProps> = {}) {
  const props: ChatHistoryPanelProps = {
    entries: [
      { key: "first", title: "Count west", moduleLabel: "Inventory" },
      { key: "second", title: "Count east", moduleLabel: "Inventory" },
      { key: "third", title: "Next order", moduleLabel: "Sales" },
    ],
    selectedKey: "second",
    archived: false,
    onArchivedChange: vi.fn(),
    search: "",
    onSearchChange: vi.fn(),
    module: "",
    modules: [{ value: "inventory", label: "Inventory" }],
    onModuleChange: vi.fn(),
    onSelect: vi.fn(),
    onNewChat: vi.fn(),
    onBack: vi.fn(),
    onSortChange: vi.fn(),
    ...overrides,
  }
  render(<ChatHistoryPanel {...props} />)
  return props
}

it("groups topics in server order and requests a fresh sort instead of reordering one page", () => {
  const props = fixture({ sort: "module" })
  const sections = screen.getAllByRole("list")
  expect(sections).toHaveLength(2)
  expect(
    within(sections[0]!)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Count west", "Count east"])
  expect(screen.getByRole("button", { name: "Count east" }).getAttribute("aria-current")).toBe("true")
  chooseSelectValue(screen.getByRole("combobox", { name: "aiChat.history.sort" }), "title")
  expect(props.onSortChange).toHaveBeenCalledWith("title")
})

it("keeps the cursor actionable on empty search pages and leaves transcript ordering alone", () => {
  const props = fixture({ entries: [], search: "stock", onMore: vi.fn() })
  expect(screen.queryByText("aiChat.history.empty")).toBeNull()
  expect(screen.queryByRole("combobox", { name: "aiChat.history.sort" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "aiChat.history.loadMore" }))
  expect(props.onMore).toHaveBeenCalledOnce()
})

it("retains the original message id when opening a matching snippet", () => {
  const entry = { key: "thread", title: "Invoices", messageId: "123", excerpt: "Invoice #123" }
  const props = fixture({ entries: [entry], search: "invoice" })
  fireEvent.click(screen.getByText("Invoice #123"))
  expect(props.onSelect).toHaveBeenCalledWith(entry)
})

it("bookmarking and filtering pins never opens another thread", () => {
  const pins = { only: false, keys: ["first"], limit: 20, onFilter: vi.fn(), onToggle: vi.fn() }
  const props = fixture({ pins })
  fireEvent.click(screen.getByRole("button", { name: "aiChat.history.unpin" }))
  fireEvent.click(screen.getByRole("button", { name: "aiChat.history.pinned" }))
  expect(pins.onToggle).toHaveBeenCalledWith("first")
  expect(pins.onFilter).toHaveBeenCalledWith(true)
  expect(props.onSelect).not.toHaveBeenCalled()
})
