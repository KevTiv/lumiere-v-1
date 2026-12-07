import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ConsolidationWorkspace } from "./consolidation-workspace"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(cleanup)

it("dismisses a consolidation cancellation by keyboard and submits the reason for the selected journal", async () => {
  const onCancel = vi.fn().mockResolvedValue(undefined)
  const noop = () => {}
  render(
    <ConsolidationWorkspace
      consolidationAccounts={[]}
      consolidationJournals={[{ id: 8n, name: "January", state: { tag: "Draft" } }]}
      eliminationEntries={[]}
      onCreateConsolidationAccount={noop}
      onUpdateConsolidationAccount={noop}
      onCreateConsolidationJournal={noop}
      onCreateEliminationEntry={noop}
      onProcessConsolidation={noop}
      onValidateConsolidation={noop}
      onCancelConsolidation={onCancel}
      onMatchEliminationEntries={noop}
      onUnmatchEliminationEntry={noop}
    />,
  )

  const open = screen.getByRole("button", { name: "common.cancel" })
  const findDialog = () => screen.findByRole("dialog", { name: "accounting.consolidation.journals.cancelTitle" })
  const getReason = (dialog: HTMLElement) => within(dialog).getByRole("textbox", { name: "accounting.consolidation.journals.cancelReasonPlaceholder" })

  fireEvent.click(open)
  let dialog = await findDialog()
  fireEvent.change(getReason(dialog), { target: { value: "Discard this reason" } })
  fireEvent.keyDown(getReason(dialog), { key: "Escape" })
  await waitFor(() => expect(dialog.isConnected).toBe(false))
  expect(onCancel).not.toHaveBeenCalled()

  fireEvent.click(open)
  dialog = await findDialog()
  expect(getReason(dialog)).toHaveProperty("value", "")
  fireEvent.change(getReason(dialog), { target: { value: "  Corrected period  " } })
  fireEvent.click(within(dialog).getByRole("button", { name: "accounting.consolidation.journals.confirmCancel" }))
  expect(onCancel).toHaveBeenCalledExactlyOnceWith(8n, "Corrected period")
  await waitFor(() => expect(dialog.isConnected).toBe(false))
})
