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
