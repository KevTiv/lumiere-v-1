import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessSection,
  ProcessStatusBadge,
  ProcessStep,
} from "./process-tree"

afterEach(cleanup)

describe("ProcessTree", () => {
  it("renders a collapsible group, branch, and curved step list with right-rail statuses", () => {
    render(
      <ProcessSection title="Operations" meta="1 active">
        <ProcessCard testId="ops-card">
          <ProcessGroup
            monogram="A"
            tone="category-1"
            title="Accounting"
            summary="1 close running"
            testId="group-accounting"
          >
            <ProcessBranch
              title="Close December 2026"
              summary="1 of 2 ready, still open: Bank reconciliation"
              testId="branch-close"
            >
              <ProcessStep
                title="Draft journals"
                detail="42 posted"
                status="done"
                testId="step-journals"
              />
              <ProcessStep
                title="Bank reconciliation"
                detail="14 unmatched lines"
                status="running"
                testId="step-bank"
              />
            </ProcessBranch>
          </ProcessGroup>
          <ProcessGroup
            monogram="I"
            title="Inventory"
            summary="Nothing runs"
            testId="group-inventory"
          />
        </ProcessCard>
      </ProcessSection>,
    )

    expect(screen.getByText("Operations")).toBeTruthy()
    expect(screen.getByTestId("group-accounting").textContent).toContain("1 close running")
    expect(screen.getByTestId("branch-close").textContent).toContain("Close December 2026")
    expect(screen.getByTestId("step-journals").getAttribute("data-status")).toBe("done")
    expect(screen.getByTestId("step-bank").getAttribute("data-status")).toBe("running")

    // Collapse group via native button trigger
    const trigger = screen.getByRole("button", { name: /Accounting/ })
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    fireEvent.click(trigger)
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByTestId("branch-close")).toBeNull()

    // Idle group with no children has no collapsible button
    expect(screen.getByTestId("group-inventory").querySelector("button")).toBeNull()
  })

  it("supports inline expandable drawers on ProcessStep without firing sibling actions", () => {
    const onApprove = vi.fn()
    render(
      <ProcessCard>
        <ProcessBranch title="AI Reviewed Plan">
          <ProcessStep
            title="Select GL account"
            detail="2 candidates"
            status="attention"
            statusLabel="Choose"
            defaultOpen
            testId="step-choice"
          >
            <div>
              <p>Account 6410 · Cloud Infrastructure</p>
              <button type="button" onClick={onApprove}>
                Approve step
              </button>
            </div>
          </ProcessStep>
        </ProcessBranch>
      </ProcessCard>,
    )

    const stepTrigger = screen.getByRole("button", { name: /Select GL account/ })
    expect(stepTrigger.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByText("Account 6410 · Cloud Infrastructure")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Approve step" }))
    expect(onApprove).toHaveBeenCalledTimes(1)

    fireEvent.click(stepTrigger)
    expect(stepTrigger.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByText("Account 6410 · Cloud Infrastructure")).toBeNull()
  })

  it("supports link-out mode on ProcessStep via href", () => {
    render(
      <ProcessCard>
        <ProcessBranch title="Queues">
          <ProcessStep
            title="Overdue invoices"
            detail="3 open"
            status="blocked"
            href="/accounting?tab=invoices"
          />
        </ProcessBranch>
      </ProcessCard>,
    )

    const link = screen.getByRole("link", { name: /Overdue invoices/ })
    expect(link.getAttribute("href")).toBe("/accounting?tab=invoices")
  })

  it("renders accessible status labels for all ProcessStatus variants", () => {
    render(
      <div>
        <ProcessStatusBadge status="done" />
        <ProcessStatusBadge status="running" />
        <ProcessStatusBadge status="attention" />
        <ProcessStatusBadge status="blocked" />
        <ProcessStatusBadge status="failed" />
        <ProcessStatusBadge status="unavailable" />
        <ProcessStatusBadge status="idle" />
      </div>,
    )

    expect(screen.getByText("Done")).toBeTruthy()
    expect(screen.getByText("Running")).toBeTruthy()
    expect(screen.getByText("Review")).toBeTruthy()
    expect(screen.getByText("Blocked")).toBeTruthy()
    expect(screen.getByText("Failed")).toBeTruthy()
    expect(screen.getByText("Unavailable")).toBeTruthy()
    expect(screen.getByText("Queued")).toBeTruthy()
  })
})
