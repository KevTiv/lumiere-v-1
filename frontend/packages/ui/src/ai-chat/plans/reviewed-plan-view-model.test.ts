import assert from "node:assert/strict"
import { test } from "vitest"
import {
  deriveReviewedPlanViewModel,
  type ReviewedPlanCardData,
} from "./reviewed-plan-view-model"

function sampleCard(
  overrides: Partial<ReviewedPlanCardData> = {},
): ReviewedPlanCardData {
  return {
    planId: "exp-12",
    flow: "expense_review",
    title: "Expense review #12 (Jean Paul)",
    summary: "Submit, budget-check, approve, and post expense sheet",
    status: "awaiting_approval",
    currentStepIndex: 1,
    checkpointSequence: 3,
    steps: [
      {
        stepId: "submit_expense_sheet",
        stepIndex: 0,
        title: "Submit expense sheet",
        description: "Submit sheet #12",
        kind: "write",
        status: "completed",
        affectedRecordCount: 1,
        monetaryLabel: "-600.00 USD",
        requiredPermissions: ["hr_expense_sheet:update"],
        candidates: [],
        requiresEscalationApprover: false,
        recordLinks: [
          {
            module: "expenses",
            entityType: "hr_expense_sheet",
            recordId: 12,
            companyId: 7,
            label: "Expense Sheet #12",
            href: "/expenses/sheets/12",
          },
        ],
      },
      {
        stepId: "approve_expense_sheet",
        stepIndex: 1,
        title: "Approve expense sheet",
        description: "Approve sheet #12 over travel budget",
        kind: "write",
        status: "awaiting_approval",
        affectedRecordCount: 1,
        monetaryLabel: "-600.00 USD",
        requiredPermissions: ["hr_expense_sheet:approve"],
        budgetWarning: "Exceeds travel-q1 limit: 600.00 USD / 500.00 USD",
        candidates: [],
        requiresEscalationApprover: true,
        recordLinks: [],
      },
    ],
    ...overrides,
  }
}

test("view model requires escalation input when active approval step exceeds budget", () => {
  const vm = deriveReviewedPlanViewModel(sampleCard())
  assert.equal(vm.flowLabel, "Expense Review")
  assert.equal(vm.completedCount, 1)
  assert.equal(vm.totalCount, 2)
  assert.equal(vm.canApproveActiveStep, true)
  assert.equal(vm.canExecuteActiveStep, false)
  assert.equal(vm.requiresEscalationInput, true)
  assert.equal(vm.allRecordLinks.length, 1)
  assert.equal(vm.allRecordLinks[0].href, "/expenses/sheets/12")
})

test("view model disables execution and offers receipt verification on uncertain side effect", () => {
  const card = sampleCard({
    status: "reconciliation_required",
    steps: [
      sampleCard().steps[0],
      {
        ...sampleCard().steps[1],
        status: "reconciliation_required",
        blockReason: "Downstream timeout; verify receipt before retrying",
      },
    ],
  })
  const vm = deriveReviewedPlanViewModel(card)
  assert.equal(vm.canExecuteActiveStep, false)
  assert.equal(vm.canApproveActiveStep, false)
  assert.equal(vm.canReconcileActiveStep, true)
  assert.match(vm.reconciliationBanner ?? "", /Downstream timeout/)
})

test("view model surfaces stale approval banner and re-enables approval", () => {
  const card = sampleCard({
    status: "awaiting_approval",
    steps: [
      sampleCard().steps[0],
      {
        ...sampleCard().steps[1],
        status: "approval_invalidated",
        invalidationReason: "Record version changed since approval",
      },
    ],
  })
  const vm = deriveReviewedPlanViewModel(card)
  assert.equal(vm.canApproveActiveStep, true)
  assert.equal(vm.canExecuteActiveStep, false)
  assert.equal(vm.staleApprovalBanner, "Record version changed since approval")
})

test("cancelled plan disables all step actions and shows cancellation banner", () => {
  const card = sampleCard({
    status: "cancelled",
    cancellationReason: "Duplicate expense sheet",
    steps: sampleCard().steps.map((step) => ({
      ...step,
      status: step.status === "completed" ? "completed" : "cancelled",
    })),
  })
  const vm = deriveReviewedPlanViewModel(card)
  assert.equal(vm.canApproveActiveStep, false)
  assert.equal(vm.canExecuteActiveStep, false)
  assert.equal(vm.canReconcileActiveStep, false)
  assert.equal(vm.canCancelPlan, false)
  assert.equal(vm.cancellationBanner, "Cancelled: Duplicate expense sheet")
})
