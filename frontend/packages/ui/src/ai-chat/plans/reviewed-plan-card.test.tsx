import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ReviewedPlanCard } from "./reviewed-plan-card"
import type { ReviewedPlanCardData } from "./reviewed-plan-view-model"

afterEach(cleanup)

function samplePlan(overrides: Partial<ReviewedPlanCardData> = {}): ReviewedPlanCardData {
  return {
    planId: "plan_01",
    flow: "purchasing",
    title: "Post CloudHosting AG Bill",
    summary: "Reconcile and post verified vendor bill",
    status: "awaiting_disambiguation",
    currentStepIndex: 1,
    checkpointSequence: 4,
    steps: [
      {
        stepId: "s1",
        stepIndex: 0,
        title: "Verify PDF & VAT",
        description: "Extracted VAT number and totals",
        kind: "read",
        status: "completed",
        affectedRecordCount: 1,
        requiredPermissions: ["account_move:read"],
        candidates: [],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
      {
        stepId: "s2",
        stepIndex: 1,
        title: "Select expense account",
        description: "Choose the GL account for hosting charges",
        kind: "disambiguate",
        status: "awaiting_disambiguation",
        affectedRecordCount: 1,
        monetaryLabel: "CHF 2,840.00",
        requiredPermissions: ["account_move:write"],
        disambiguationPrompt: "Pick the matching expense account:",
        candidates: [
          {
            candidateId: "acc-6410",
            organizationId: 1,
            companyId: 1,
            entityType: "account",
            recordId: 6410,
            label: "Cloud Infrastructure",
            reference: "6410",
          },
        ],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
    ],
    ...overrides,
  }
}

describe("ReviewedPlanCard", () => {
  it("renders completed steps collapsed and auto-expands the active disambiguation step", () => {
    const onSelectChoice = vi.fn()
    render(<ReviewedPlanCard plan={samplePlan()} onSelectChoice={onSelectChoice} />)

    expect(screen.getByText("Post CloudHosting AG Bill")).toBeTruthy()
    expect(screen.getByText("Verified")).toBeTruthy()
    expect(screen.queryByText("Extracted VAT number and totals")).toBeNull()

    expect(screen.getByText("Pick the matching expense account:")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cloud Infrastructure (6410)" }))
    expect(onSelectChoice).toHaveBeenCalledWith("s2", "acc-6410")
  })

  it("supports approving an active awaiting_approval step", () => {
    const onApproveStep = vi.fn()
    const plan = samplePlan({
      status: "awaiting_approval",
      steps: [
        samplePlan().steps[0]!,
        {
          ...samplePlan().steps[1]!,
          kind: "write",
          status: "awaiting_approval",
          candidates: [],
        },
      ],
    })
    render(<ReviewedPlanCard plan={plan} onApproveStep={onApproveStep} />)

    fireEvent.click(screen.getByRole("button", { name: "Approve step" }))
    expect(onApproveStep).toHaveBeenCalledWith("s2", undefined)
  })
})
