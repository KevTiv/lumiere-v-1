import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useFormDialog } from "./use-form-dialog"

vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({
  useAiFormSuggest: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}))

afterEach(cleanup)

it("cancels an open record dialog without submitting its stale form values", async () => {
  const { result } = renderHook(() => useFormDialog())
  let answer!: Promise<Record<string, unknown> | null>
  act(() => {
    answer = result.current.askForm({ title: "Edit plan", fields: [] })
  })
  expect(result.current.formDialog).not.toBeNull()
  act(() => result.current.cancelForm())
  await expect(answer).resolves.toBeNull()
  expect(result.current.formDialog).toBeNull()
  act(() => result.current.cancelForm())
  expect(result.current.formDialog).toBeNull()
})


it("uses a compact dialog for a one-field action and still resolves the submitted value", async () => {
  const { result } = renderHook(() => useFormDialog())
  let answer!: Promise<Record<string, unknown> | null>
  act(() => {
    answer = result.current.askForm({
      title: "Set task status",
      size: "sm",
      submitLabel: "Save status",
      fields: [{ id: "status", name: "status", label: "Status", type: "text", required: true }],
    })
  })
  render(result.current.formDialog)
  expect(screen.getByRole("dialog", { name: "Set task status" }).getAttribute("data-size")).toBe("confirmation")
  fireEvent.change(screen.getByTestId("form-field-status"), { target: { value: "Ready" } })
  fireEvent.click(screen.getByRole("button", { name: "Save status" }))
  await expect(answer).resolves.toEqual({ status: "Ready" })
})
