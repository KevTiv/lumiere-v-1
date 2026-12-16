import { createRef } from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import { DialogTrigger } from "./dialog"
import { ErpModal, ModalSplit } from "./erp-modal"

afterEach(cleanup)

it("keeps modal slots, viewport constraints, and focus behavior on the shared popup", async () => {
  const popupRef = createRef<HTMLDivElement>()
  render(
    <ErpModal
      size="review"
      title="Review invoice"
      description="Inspect the document before approving it."
      trigger={<DialogTrigger>Open review</DialogTrigger>}
      actions={<button type="button">Approve</button>}
      bodyProps={{ spacing: "compact" }}
      contentProps={{
        ref: popupRef,
        viewport: "fullscreen-on-mobile",
        closeLabel: "Dismiss review",
      }}
    >
      <ModalSplit stackOrder="aside-first" aside={<button type="button">Invoice details</button>}>
        Invoice document
      </ModalSplit>
    </ErpModal>,
  )

  const opener = screen.getByRole("button", { name: "Open review" })
  opener.focus()
  fireEvent.click(opener)

  const dialog = screen.getByRole("dialog", { name: "Review invoice" })
  const heading = screen.getByRole("heading", { name: "Review invoice" })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  expect(popupRef.current).toBe(dialog)
  expect(dialog.style.maxWidth).toContain("72rem")
  expect(dialog.style.maxWidth).toContain("--dialog-max-width")
  expect(dialog.querySelector("[data-modal-region=body]")?.classList.contains("gap-3")).toBe(true)
  expect(dialog.querySelector("[data-slot=modal-split-layout]")?.firstElementChild?.getAttribute("data-slot")).toBe("modal-split-aside")
  expect(screen.getByRole("button", { name: "Approve" }).parentElement?.dataset.modalRegion).toBe("footer")

  fireEvent.click(screen.getByRole("button", { name: "Dismiss review" }))
  await waitFor(() => expect(document.activeElement).toBe(opener))
  expect(popupRef.current).toBeNull()
})

it("allows custom fullscreen viewers to own scrolling without reserving a missing close control", () => {
  render(
    <ErpModal
      defaultOpen
      size="document"
      title="File preview"
      bodyProps={{ scroll: "contained", padding: "none" }}
      contentProps={{ viewport: "fullscreen", showCloseButton: false }}
    >
      Document preview
    </ErpModal>,
  )

  const dialog = screen.getByRole("dialog", { name: "File preview" })
  expect(dialog.style.maxHeight).toBe("100dvh")
  expect(dialog.style.maxWidth).toBe("100dvw")
  expect(dialog.dataset.reserveClose).toBeUndefined()
  const body = screen.getByText("Document preview")
  expect(body.dataset.scroll).toBe("contained")
  expect(body.classList.contains("px-4")).toBe(false)
  expect(body.classList.contains("py-(--panel-padding)")).toBe(false)
  expect(dialog.classList.contains("rounded-none")).toBe(true)
  expect(dialog.querySelector("[data-slot=dialog-footer]")).toBeNull()
})
