import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ProcessTimeline, ProcessViewToggle } from "./process-timeline"

afterEach(cleanup)

describe("ProcessTimeline", () => {
  it("renders parallel rows, ruler ticks, legend, and elapsed duration", () => {
    render(
      <ProcessTimeline
        rows={[
          {
            id: "warehouse",
            title: "Warehouse receiving",
            detail: "3 pallets verified",
            status: "done",
            segments: [
              { id: "s1", startPercent: 0, widthPercent: 25, tone: "info", label: "Reads" },
              { id: "s2", startPercent: 30, widthPercent: 40, tone: "success", label: "Verified" },
            ],
            testId: "tl-row-warehouse",
          },
          {
            id: "finance",
            title: "Finance sign-off",
            detail: "Waiting on approval",
            status: "attention",
            segments: [
              { id: "s3", startPercent: 10, widthPercent: 120, tone: "warning", label: "Human gate" },
            ],
            testId: "tl-row-finance",
          },
        ]}
        ticks={["0m", "4m", "Now"]}
        legend={[
          { label: "Reads", tone: "info" },
          { label: "Verified", tone: "success" },
        ]}
        elapsedLabel="8m 42s"
      />,
    )

    expect(screen.getByTestId("tl-row-warehouse").textContent).toContain("Warehouse receiving")
    expect(screen.getByTestId("tl-row-finance").textContent).toContain("Finance sign-off")
    expect(screen.getByText("0m")).toBeTruthy()
    expect(screen.getByText("Now")).toBeTruthy()
    expect(screen.getByText("8m 42s")).toBeTruthy()
    expect(screen.getAllByText("Reads").length).toBeGreaterThanOrEqual(1)
  })

  it("renders nothing when rows are empty", () => {
    const { container } = render(<ProcessTimeline rows={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it("switches between Tree and Timeline via ProcessViewToggle", () => {
    const onChange = vi.fn()
    render(<ProcessViewToggle value="tree" onValueChange={onChange} />)

    const treeBtn = screen.getByRole("button", { name: "Tree" })
    const timelineBtn = screen.getByRole("button", { name: "Timeline" })

    expect(treeBtn.getAttribute("aria-pressed")).toBe("true")
    expect(timelineBtn.getAttribute("aria-pressed")).toBe("false")

    fireEvent.click(timelineBtn)
    expect(onChange).toHaveBeenCalledWith("timeline")
  })
})
