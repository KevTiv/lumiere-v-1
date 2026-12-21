import assert from "node:assert/strict"
import test from "node:test"
import {
  buildRecordLinkHref,
  collectAuthoritativeLinks,
  isPlanOverBudget,
  ReviewedPlanClient,
  summarizeStepEstimate,
  type ReviewedPlanTransport,
} from "./plan-client"
import { loadActivePlanPointer, MemoryPlanStorage } from "./plan-storage"
import type {
  PlanActorScope,
  ReviewedPlan,
  ReviewedPlanActionPayload,
  ReviewedPlanActionResponse,
} from "./types"

function makePlan(overrides: Partial<ReviewedPlan> = {}): ReviewedPlan {
  return {
    schemaVersion: 1,
    planId: "plan-q2p-42",
    organizationId: 7,
    companyId: 12,
    runId: 202,
    flow: "quote_to_payment",
    title: "Quote-to-payment for Acme Corporation",
    summary: "Multi-step sales fulfillment and payment reconciliation",
    actorIdentity: "user-alice",
    status: "awaiting_approval",
    currentStepIndex: 0,
    steps: [
      {
        stepId: "confirm_sales_order",
        stepIndex: 0,
        title: "Confirm sales quotation",
        description: "Confirm quotation SO #42",
        kind: "write",
        nativeCommand: "confirm_sales_order",
        status: "awaiting_approval",
        estimate: {
          affectedRecordCount: 1,
          affectedRecords: [
            { entityType: "sale_order", recordId: 42, label: "SO #42" },
          ],
          monetaryImpact: {
            amountMinor: 100_000,
            currency: "USD",
            direction: "credit",
          },
          requiredPermissions: [
            { resource: "sale_order", action: "read" },
            { resource: "sale_order", action: "confirm" },
          ],
          priceSnapshotVersions: [],
        },
        requestKey: "plan:7:12:step:0:abcdef0123456789abcdef0123456789",
        recordLinks: [],
      },
      {
        stepId: "validate_delivery",
        stepIndex: 1,
        title: "Validate outgoing delivery",
        description: "Deliver 10 units from WH #5",
        kind: "write",
        nativeCommand: "execute_reviewed_sale_step",
        status: "pending",
        estimate: {
          affectedRecordCount: 2,
          affectedRecords: [],
          stockImpact: {
            productId: 47,
            warehouseId: 5,
            quantityDelta: -10,
            unit: "Units",
          },
          requiredPermissions: [
            { resource: "stock_picking", action: "write" },
            { resource: "stock_move", action: "write" },
          ],
          priceSnapshotVersions: [],
        },
        requestKey: "plan:7:12:step:1:11112222333344445555666677778888",
        recordLinks: [],
      },
    ],
    lineage: {
      sequence: 1,
      concurrencyVersion: 1,
      checkpointHash: "a".repeat(64),
      updatedAtMicros: 1_700_000_000_000_000,
    },
    createdAtMicros: 1_700_000_000_000_000,
    updatedAtMicros: 1_700_000_000_000_000,
    ...overrides,
  }
}

const aliceScope: PlanActorScope = {
  organizationId: 7,
  companyId: 12,
  actorIdentity: "user-alice",
}

test("browser close after approval restores persisted step and isolates other actors/companies", async () => {
  const storage = new MemoryPlanStorage()
  const approvedPlan = makePlan({
    status: "approved",
    lineage: {
      sequence: 2,
      concurrencyVersion: 2,
      checkpointHash: "b".repeat(64),
      parentCheckpointHash: "a".repeat(64),
      updatedAtMicros: 1_700_000_001_000_000,
    },
    steps: [
      {
        ...makePlan().steps[0],
        status: "approved",
        approval: {
          approvedBy: "user-alice",
          approvedAtMicros: 1_700_000_001_000_000,
          approvalFingerprint: "f".repeat(64),
          recordVersions: { "sale_order:42": "rev-1" },
          quotedAmountMinor: 100_000,
          quotedCurrency: "USD",
          priceSnapshotVersions: [],
          permissionsFingerprint: "p".repeat(64),
        },
      },
      makePlan().steps[1],
    ],
  })

  const sentActions: ReviewedPlanActionPayload[] = []
  const transport: ReviewedPlanTransport = {
    async sendAction(_companyId, _planId, action): Promise<ReviewedPlanActionResponse> {
      sentActions.push(action)
      if (action.kind === "approve_step") {
        return { kind: "plan", plan: approvedPlan }
      }
      if (action.kind === "resume") {
        return {
          kind: "resumed",
          result: {
            plan: approvedPlan,
            recoveredStepIds: [],
          },
        }
      }
      throw new Error(`Unexpected action ${action.kind}`)
    },
  }

  const clientBeforeClose = new ReviewedPlanClient(transport, storage)
  const saved = await clientBeforeClose.approveStep(
    aliceScope,
    "plan-q2p-42",
    "confirm_sales_order",
  )
  assert.equal(saved.status, "approved")
  assert.ok(loadActivePlanPointer(storage, aliceScope))

  // Other company or user cannot see Alice's saved plan pointer
  assert.equal(
    loadActivePlanPointer(storage, { ...aliceScope, companyId: 99 }),
    null,
  )
  assert.equal(
    loadActivePlanPointer(storage, { ...aliceScope, actorIdentity: "user-bob" }),
    null,
  )

  // Fresh client instance after browser reload restores exact approved step
  const clientAfterReload = new ReviewedPlanClient(transport, storage)
  const resumed = await clientAfterReload.resumeSavedPlan(aliceScope)
  assert.ok(resumed)
  assert.equal(resumed.plan.currentStepIndex, 0)
  assert.equal(resumed.plan.steps[0].status, "approved")
  assert.deepEqual(
    sentActions.map((a) => a.kind),
    ["approve_step", "resume"],
  )
})

test("lost HTTP response recovers via resume without duplicating write and records authoritative links", async () => {
  const storage = new MemoryPlanStorage()
  const base = makePlan({ status: "approved" })
  const recoveredPlan = makePlan({
    status: "awaiting_approval",
    currentStepIndex: 1,
    steps: [
      {
        ...base.steps[0],
        status: "completed",
        recordLinks: [
          {
            module: "sales",
            entityType: "sale_order",
            recordId: 42,
            companyId: 12,
            label: "SO #42",
            href: "/sales/orders/42",
          },
        ],
      },
      { ...base.steps[1], status: "awaiting_approval" },
    ],
  })

  const transport: ReviewedPlanTransport = {
    async sendAction(_companyId, _planId, action): Promise<ReviewedPlanActionResponse> {
      if (action.kind === "execute_step") {
        throw new Error("network connection reset before response arrived")
      }
      if (action.kind === "resume") {
        return {
          kind: "resumed",
          result: {
            plan: recoveredPlan,
            recoveredStepIds: ["confirm_sales_order"],
          },
        }
      }
      throw new Error(`Unexpected action ${action.kind}`)
    },
  }

  const client = new ReviewedPlanClient(transport, storage)
  client.rememberPlan(base)

  await assert.rejects(
    () => client.executeStep(aliceScope, "plan-q2p-42"),
    /network connection reset/,
  )

  // Pointer is still persisted after the failed HTTP call
  assert.equal(
    loadActivePlanPointer(storage, aliceScope)?.lastPendingRequestKey,
    base.steps[0].requestKey,
  )

  // Resume recovers the verified receipt and advances to step 1 without re-executing step 0
  const resumed = await client.resumeSavedPlan(aliceScope)
  assert.ok(resumed)
  assert.deepEqual(resumed.recoveredStepIds, ["confirm_sales_order"])
  assert.equal(resumed.plan.currentStepIndex, 1)
  const links = collectAuthoritativeLinks(resumed.plan)
  assert.equal(links.length, 1)
  assert.equal(links[0].href, "/sales/orders/42")
})

test("cancellation clears active browser pointer and stale approval surfaces cleanly", async () => {
  const storage = new MemoryPlanStorage()
  const stalePlan = makePlan({
    status: "awaiting_approval",
    steps: [
      {
        ...makePlan().steps[0],
        status: "approval_invalidated",
        invalidationReason: "quoted amount changed since approval",
      },
      makePlan().steps[1],
    ],
  })
  const cancelledPlan = makePlan({
    status: "cancelled",
    cancellation: {
      cancelledBy: "user-alice",
      cancelledAtMicros: 1_700_000_005_000_000,
      reason: "price changed too much",
    },
    steps: makePlan().steps.map((s) => ({ ...s, status: "cancelled" as const })),
  })

  const transport: ReviewedPlanTransport = {
    async sendAction(_companyId, _planId, action): Promise<ReviewedPlanActionResponse> {
      if (action.kind === "execute_step") {
        return {
          kind: "execution",
          result: {
            outcome: "stale_approval_blocked",
            plan: stalePlan,
            stepId: "confirm_sales_order",
            reason: "quoted amount changed since approval",
          },
        }
      }
      if (action.kind === "cancel") {
        return { kind: "plan", plan: cancelledPlan }
      }
      throw new Error(`Unexpected action ${action.kind}`)
    },
  }

  const client = new ReviewedPlanClient(transport, storage)
  client.rememberPlan(makePlan())

  const execResult = await client.executeStep(aliceScope, "plan-q2p-42")
  assert.equal(execResult.outcome, "stale_approval_blocked")
  assert.ok(loadActivePlanPointer(storage, aliceScope))

  const cancelled = await client.cancelPlan(
    aliceScope,
    "plan-q2p-42",
    "price changed too much",
  )
  assert.equal(cancelled.status, "cancelled")
  assert.equal(loadActivePlanPointer(storage, aliceScope), null)
})

test("step estimate formatting, budget warning detection, and authoritative record hrefs", () => {
  const overBudgetStep = {
    ...makePlan().steps[0],
    estimate: {
      ...makePlan().steps[0].estimate,
      monetaryImpact: {
        amountMinor: 25_000,
        currency: "USD",
        direction: "debit" as const,
      },
      budgetConstraint: {
        budgetKey: "dept:ops-q1",
        limitMinor: 100_000,
        committedMinor: 90_000,
        currency: "USD",
        escalationRole: "finance_controller",
      },
    },
  }

  assert.equal(isPlanOverBudget(overBudgetStep), true)
  const summary = summarizeStepEstimate(overBudgetStep.estimate)
  assert.equal(summary.affectedSummary, "1 record affected")
  assert.equal(summary.monetarySummary, "-250.00 USD")
  assert.match(summary.budgetWarning ?? "", /finance_controller escalation required/)

  assert.equal(buildRecordLinkHref("sales", "sale_order", 42), "/sales/orders/42")
  assert.equal(
    buildRecordLinkHref("purchasing", "purchase_order", 17),
    "/purchasing/orders/17",
  )
  assert.equal(
    buildRecordLinkHref("inventory", "inventory_exception", 9),
    "/inventory/exceptions/9",
  )
  assert.equal(
    buildRecordLinkHref("expenses", "hr_expense_sheet", 12),
    "/expenses/sheets/12",
  )
  assert.equal(
    buildRecordLinkHref("reports", "financial_report", 77),
    "/reports/financial/77",
  )
})

test("client refuses cross-company plan returned by a buggy server", async () => {
  const storage = new MemoryPlanStorage()
  const wrongCompanyPlan = makePlan({ companyId: 999 })
  const transport: ReviewedPlanTransport = {
    async sendAction(): Promise<ReviewedPlanActionResponse> {
      return {
        kind: "resumed",
        result: { plan: wrongCompanyPlan, recoveredStepIds: [] },
      }
    },
  }
  const client = new ReviewedPlanClient(transport, storage)
  client.rememberPlan(makePlan())
  await assert.rejects(
    () => client.resumeSavedPlan(aliceScope),
    /Persisted plan scope mismatch/,
  )
})
