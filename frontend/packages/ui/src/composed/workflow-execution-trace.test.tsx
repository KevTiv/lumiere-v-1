import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { WorkflowExecutionTrace } from "../../../../web/app/(modules)/workflows/workflow-execution-trace"
import { makeStep, type Design } from "../../../../web/app/(modules)/workflows/workflow-design"
import { RunObservation } from "../../../../web/app/(modules)/ai-harness/run-observation-panel"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options?.defaultValue) return String(options.defaultValue)
      if (options?.id != null) return `${key}:${String(options.id)}`
      if (options?.number != null) return `Step ${String(options.number)}`
      if (options?.count != null) return `${key}:${String(options.count)}`
      if (options?.duration != null) return `${String(options.duration)} ms`
      return key
    },
  }),
}))

afterEach(cleanup)

describe("Wave 2 ProcessTree & ProcessTimeline integrations", () => {
  it("renders WorkflowExecutionTrace in Tree view and switches to Timeline view", () => {
    const design: Design = {
      layout: [],
      purchase_gate: null,
      sales_shortage: false,
      record_event: false,
      schedule: null,
      steps: [
        { ...makeStep("Condition", "check"), name: "Budget Check" },
        { ...makeStep("Approval", "approve"), name: "Finance Approval" },
      ],
    }

    render(
      <WorkflowExecutionTrace
        versionName="CapEx v1"
        design={design}
        instance={{
          id: 42,
          organizationId: 1,
          companyId: 1,
          workflowVersionId: 1,
          revision: 2,
          state: { tag: "Active" },
          activeTokenCount: 1,
          startedAt: "2026-12-30T09:00:00Z",
        }}
        nodes={[
          { organizationId: 1, companyId: 1, workflowVersionId: 1, nodeKey: "check", name: "Budget Check" },
          { organizationId: 1, companyId: 1, workflowVersionId: 1, nodeKey: "approve", name: "Finance Approval" },
        ]}
        edges={[]}
        events={[
          {
            organizationId: 1,
            companyId: 1,
            workflowVersionId: 1,
            instanceId: 42,
            priorRevision: 0,
            nextRevision: 1,
            priorNodeKey: "start",
            nextNodeKey: "check",
            commandKindTag: "Start",
            recordedAt: "2026-12-30T09:00:00Z",
          },
          {
            organizationId: 1,
            companyId: 1,
            workflowVersionId: 1,
            instanceId: 42,
            priorRevision: 1,
            nextRevision: 2,
            priorNodeKey: "check",
            nextNodeKey: "approve",
            commandKindTag: "Branch",
            conditionResult: true,
            recordedAt: "2026-12-30T09:02:00Z",
          },
        ]}
      />,
    )

    expect(screen.getByText("Run started")).toBeTruthy()
    expect(screen.getByText("Condition matched")).toBeTruthy()
    expect(screen.getByText("Finance Approval")).toBeTruthy()

    const timelineBtn = screen.getByRole("button", { name: "Timeline" })
    fireEvent.click(timelineBtn)
    expect(screen.getByTestId("process-timeline")).toBeTruthy()
    expect(screen.getByText("2m 0s")).toBeTruthy()
  })

  it("renders RunObservation steps as expandable ProcessTree and switches to Timeline", () => {
    render(
      <RunObservation
        observation={{
          status: "success",
          data: {
            runId: 99,
            status: "Completed",
            stepCount: 2,
            tokensUsed: 1200,
            answerOutcome: { released: true, withholdReason: null, repairAttempts: 0 },
            contributionIds: [],
            claimIds: [],
            economics: null,
            transcript: [
              {
                id: 1,
                stepNo: 1,
                toolName: "query_moves",
                inputHash: "sha256:abc",
                resultSummary: "Loaded 12 journal entries",
                outputRowCount: 12,
                durationMs: 300,
                error: false,
              },
              {
                id: 2,
                stepNo: 2,
                toolName: "post_bill",
                inputHash: null,
                resultSummary: "Budget check failed",
                outputRowCount: 0,
                durationMs: 150,
                error: true,
              },
            ],
          },
        }}
      />,
    )

    expect(screen.getByText("Loaded 12 journal entries")).toBeTruthy()
    expect(screen.getByText("Budget check failed")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /Step 1/ }))
    expect(screen.getAllByText("query_moves").length).toBeGreaterThanOrEqual(1)

    fireEvent.click(screen.getByRole("button", { name: "Timeline" }))
    expect(screen.getByTestId("process-timeline")).toBeTruthy()
    expect(screen.getByText("450 ms")).toBeTruthy()
  })
})
