import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Dialog, DialogContent, DialogTitle } from "../components/dialog"
import { useChangedSinceOpen, useDiscardGuard } from "./use-discard-guard"

afterEach(cleanup)

function Harness({ onClose, pending }: { onClose: () => void; pending?: boolean }) {
  const [name, setName] = useState("Reader")
  const dirty = useChangedSinceOpen({ name })
  const { requestClose, discardPrompt } = useDiscardGuard({ dirty, pending, onClose })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
      <DialogContent>
        <DialogTitle>Role</DialogTitle>
        {discardPrompt}
        <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      </DialogContent>
    </Dialog>
  )
}

const input = () => screen.getByLabelText("Name")
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
const edit = (value: string) => { input().focus(); fireEvent.change(input(), { target: { value } }) }
const prompt = () => screen.queryByTestId("discard-changes-dialog")

describe("useDiscardGuard", () => {
  it("closes at once when nothing changed, including an edit that was undone", () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    edit("Other")
    edit("Reader")
    escape()
    expect(prompt()).toBeNull()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it("asks when changed, focuses Keep editing, and returns to the field", () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    edit("Other")
    escape()
    expect(onClose).not.toHaveBeenCalled()
    const keep = screen.getByTestId("discard-changes-keep")
    expect(document.activeElement).toBe(keep)
    fireEvent.click(keep)
    expect(prompt()).toBeNull()
    expect(document.activeElement).toBe(input())
    expect(input()).toHaveProperty("value", "Other")
  })

  it("asks on an outside click, and closes on Discard", async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    edit("Other")
    // The dialog starts listening for outside presses one task after it opens.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(prompt()).not.toBeNull()
    fireEvent.click(screen.getByTestId("discard-changes-confirm"))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it("ignores close requests while saving", () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} pending />)
    escape()
    edit("Other")
    escape()
    expect(prompt()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})
