import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { BuilderDraftReview } from "@/app/(modules)/workflows/builder-draft-review"
import { templateDraft } from "@/app/(modules)/workflows/builder-graph"
import { installSelectDomShims } from "../components/select-test-utils"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

beforeAll(installSelectDomShims)
afterEach(cleanup)

it("clearing a sample signal resets subsequent choices in the workflow preview", () => {
  const draft = templateDraft("signal", "demo", (kind) => kind)
  render(<BuilderDraftReview original={draft} draft={draft} onSelect={vi.fn()} />)
  fireEvent.click(screen.getByText(/common.formPreview.label/))

  function choose(step: string, value: string) {
    const trigger = screen.getByRole("combobox", { name: step + " · workflows.diagram.signal" })
    fireEvent.keyDown(trigger, { key: "Enter" })
    fireEvent.click(screen.getByRole("option", { name: value }))
  }

  choose("Start", "begin")
  choose("Decision", "finish")
  expect(screen.getByRole("button", { name: "3. End" })).toBeTruthy()

  choose("Start", "workflows.builder.choose")
  expect(screen.getAllByRole("combobox")).toHaveLength(1)
  choose("Start", "begin")
  expect(screen.getAllByRole("combobox")).toHaveLength(2)
  expect(screen.queryByRole("button", { name: "3. End" })).toBeNull()
})

it("compares visible workflow changes and only links steps still in the draft", () => {
  const original = templateDraft("signal", "demo", kind => kind)
  const draft = structuredClone(original)
  draft.nodes[1]!.name = "Review budget"
  draft.name = "Budget routing"
  draft.nodes.pop()
  draft.edges.pop()
  const onSelect = vi.fn()
  render(<BuilderDraftReview original={original} draft={draft} onSelect={onSelect} />)
  fireEvent.click(screen.getByText(/recordChanges.title/))
  const select = screen.getByRole("button", { name: "workflows.builder.selectStep" })
  fireEvent.click(select)
  expect(onSelect).toHaveBeenCalledWith("check")
  expect(document.querySelectorAll('[data-diff-mark="removed"]').length).toBeGreaterThan(0)
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "BUDGET" } })
  expect(document.querySelectorAll("dt")).toHaveLength(2)
  expect(document.querySelectorAll('[data-value-kind="absent"]')).toHaveLength(0)
})

it("keeps a rename on its own step without showing changes to neighboring connections", () => {
  const original = templateDraft("signal", "demo", kind => kind)
  const draft = structuredClone(original)
  draft.nodes[1]!.name = "Authorize request"
  render(<BuilderDraftReview original={original} draft={draft} onSelect={vi.fn()} />)
  fireEvent.click(screen.getByText(/recordChanges.title/))
  expect(screen.getByText("Authorize request")).toBeTruthy()
  expect(screen.queryByText("workflows.builder.connection")).toBeNull()
  expect(document.querySelectorAll("dt")).toHaveLength(1)
})
