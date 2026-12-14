// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { RecordInspectorHeader, WorkspaceSplitView } from "./workspace-split-view"

afterEach(cleanup)

describe("WorkspaceSplitView", () => {
  it("stacks list and inspector in narrow containers when narrowMode is stack", () => {
    render(
      <WorkspaceSplitView
        narrowMode="stack"
        data-testid="split-view"
        list={<div>Order list</div>}
        inspector={<div>Order detail</div>}
      />,
    )

    expect(screen.getByTestId("split-view").getAttribute("data-layout")).toBe("stack")
    expect(screen.getByText("Order list")).toBeTruthy()
    expect(screen.getByText("Order detail")).toBeTruthy()
  })

  it("renders inspector inside a slide-over sheet in narrow sheet mode and supports close", () => {
    const onClose = vi.fn()
    render(
      <WorkspaceSplitView
        narrowMode="sheet"
        inspectorOpen
        inspectorTitle="Approval #42"
        onInspectorClose={onClose}
        data-testid="sheet-split"
        list={<div>Approval queue</div>}
        inspector={
          <RecordInspectorHeader
            title="Approval #42"
            subtitle="Pending finance review"
            onClose={onClose}
          />
        }
      />,
    )

    expect(screen.getByTestId("sheet-split").getAttribute("data-layout")).toBe("sheet")
    expect(screen.getByText("Approval queue")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Close inspector" }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
