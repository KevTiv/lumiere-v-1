"use client"

import { useState } from "react"
import { Moon, PanelRightClose, PanelRightOpen, Shield, Sparkles, Sun, Truck } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  DashboardGrid,
  DashboardHeader,
  DashboardSidebar,
  DashboardWorkspace,
  PeriodCloseChecklist,
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessSection,
  ProcessStep,
  ProcessTimeline,
  ProcessViewToggle,
  type ProcessViewMode,
} from "@lumiere/ui"
import { WorkspaceNav } from "@lumiere/ui/pages/workspace-nav"
import { Tabs, TabsContent } from "@lumiere/ui/components/tabs"
import type { ModuleTab } from "@lumiere/ui/lib/module-types"
import { RBACProvider } from "@lumiere/ui/lib/rbac-context"
import { WorkspaceProfileProvider } from "@lumiere/ui/lib/workspace-profile-context"
import { ReviewedPlanCard } from "@/components/ai-chat/plans/reviewed-plan-card"
import type { ReviewedPlanCardData } from "@/components/ai-chat/plans/reviewed-plan-view-model"
import { accountingWorkspaceNavigation } from "@/lib/accounting-workspace-navigation"
import { dashboardConfigs } from "@/lib/dashboard-config"
import { OwnerControlLoop } from "../(modules)/overview/owner-control-loop"
import { WorkflowExecutionTrace } from "../(modules)/workflows/workflow-execution-trace"
import { makeStep, type Design } from "../(modules)/workflows/workflow-design"
import { RunObservation } from "../(modules)/ai-harness/run-observation-panel"

const ts = (iso: string) => ({
  microsSinceUnixEpoch: BigInt(Date.parse(`${iso}T00:00:00.000Z`)) * 1000n,
})

const SAMPLE_FISCAL_YEARS = [{ id: 1n, companyId: 1n, name: "FY 2026" }]

const SAMPLE_PERIODS = [
  {
    id: 12n,
    companyId: 1n,
    name: "December 2026",
    code: "2026-12",
    dateFrom: ts("2026-12-01"),
    dateTo: ts("2026-12-31"),
    state: { tag: "Open" },
  },
  {
    id: 11n,
    companyId: 1n,
    name: "November 2026",
    code: "2026-11",
    dateFrom: ts("2026-11-01"),
    dateTo: ts("2026-11-30"),
    state: { tag: "Closed" },
  },
]

const SAMPLE_MOVES = [
  {
    id: 401n,
    companyId: 1n,
    name: "MISC/2026/0401",
    date: ts("2026-12-18"),
    state: { tag: "Draft" },
  },
  {
    id: 402n,
    companyId: 1n,
    name: "BILL/2026/0402",
    date: ts("2026-12-22"),
    state: { tag: "Draft" },
  },
  {
    id: 398n,
    companyId: 1n,
    name: "INV/2026/0398",
    date: ts("2026-12-12"),
    state: { tag: "Posted" },
  },
]

const SAMPLE_BANK_STATEMENTS = [{ id: 7n, companyId: 1n, name: "UBS Operating · Dec 2026" }]

const SAMPLE_BANK_LINES = [
  {
    id: 901n,
    companyId: 1n,
    statementId: 7n,
    paymentRef: "Helvetia Retail · INV/2026/0398",
    date: ts("2026-12-19"),
    amount: 12400,
    isReconciled: false,
  },
  {
    id: 902n,
    companyId: 1n,
    statementId: 7n,
    paymentRef: "UBS Monthly Wire Fee",
    date: ts("2026-12-29"),
    amount: -35,
    isReconciled: false,
  },
]

const SAMPLE_FINANCIAL_REPORTS = [
  {
    id: 51n,
    companyId: 1n,
    reportType: { tag: "TrialBalance" },
    state: { tag: "Generated" },
    dateFrom: ts("2026-12-01"),
    dateTo: ts("2026-12-31"),
  },
]

function initialSamplePlan(): ReviewedPlanCardData {
  return {
    planId: "plan_01J9X48",
    flow: "purchasing",
    title: "Reconcile & Post CloudHosting AG Bill",
    summary: "Verify VAT, match supplier PO, confirm expense account, and post bill",
    status: "awaiting_disambiguation",
    currentStepIndex: 2,
    checkpointSequence: 4,
    steps: [
      {
        stepId: "step-1",
        stepIndex: 0,
        title: "Extract PDF & verify Swiss VAT",
        description: "Verified CHE-114.289.012 MWST and 8.1% tax breakdown.",
        kind: "read",
        status: "completed",
        affectedRecordCount: 1,
        monetaryLabel: "CHF 2,840.00",
        requiredPermissions: ["account_move:read"],
        candidates: [],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
      {
        stepId: "step-2",
        stepIndex: 1,
        title: "Match supplier & budget headroom",
        description: "Matched partner CloudHosting AG (#482) within Q4 IT budget.",
        kind: "read",
        status: "completed",
        affectedRecordCount: 1,
        requiredPermissions: ["res_partner:read"],
        candidates: [],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
      {
        stepId: "step-3",
        stepIndex: 2,
        title: "Select expense GL account",
        description: "Choose the ledger account for monthly hosting infrastructure charges.",
        kind: "disambiguate",
        status: "awaiting_disambiguation",
        affectedRecordCount: 1,
        monetaryLabel: "CHF 2,840.00",
        requiredPermissions: ["account_move:write"],
        disambiguationPrompt: "Pick the expense account for CloudHosting AG:",
        candidates: [
          {
            candidateId: "acc-6410",
            organizationId: 1,
            companyId: 1,
            entityType: "account",
            recordId: 6410,
            label: "Cloud Infrastructure & Hosting",
            reference: "6410",
          },
          {
            candidateId: "acc-6570",
            organizationId: 1,
            companyId: 1,
            entityType: "account",
            recordId: 6570,
            label: "Software Subscriptions",
            reference: "6570",
          },
        ],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
      {
        stepId: "step-4",
        stepIndex: 3,
        title: "Post vendor bill to General Ledger",
        description: "Creates and posts the balanced vendor bill move with receipt evidence.",
        kind: "write",
        status: "pending",
        affectedRecordCount: 1,
        monetaryLabel: "CHF 2,840.00",
        requiredPermissions: ["account_move:post"],
        candidates: [],
        requiresEscalationApprover: false,
        recordLinks: [],
      },
    ],
  }
}

type PreviewPage = "overview" | "accounting" | "workflows"

function WorkflowsPreview() {
  const [workflowView, setWorkflowView] = useState<ProcessViewMode>("tree")

  return (
    <ProcessSection
      title="Workflows · Parallel Execution"
      meta="Tree & Timeline companion views"
    >
      <ProcessCard>
        <ProcessGroup
          monogram="P"
          tone="category-3"
          title="Purchasing · CapEx Approval"
          summary="1 running · 1 of 3 ready"
          defaultOpen
        >
          <ProcessBranch
            title="PO-0819 · Parallel 3-Way Match"
            summary="1 of 3 ready, still open: Finance sign-off, Legal review"
            bodyMode={workflowView === "tree" ? "tree" : "custom"}
            actions={
              <ProcessViewToggle
                value={workflowView}
                onValueChange={setWorkflowView}
                testId="preview-workflow-view-toggle"
              />
            }
          >
            {workflowView === "tree" ? (
              <>
                <ProcessStep
                  icon={<Truck />}
                  iconTone="category-4"
                  title="Warehouse receiving"
                  detail="3 of 3 pallets inspected"
                  status="done"
                />
                <ProcessStep
                  icon={<Sparkles />}
                  iconTone="category-5"
                  title="Finance budget sign-off"
                  detail="Assigned to M. Weber · CHF 48,500"
                  status="attention"
                />
                <ProcessStep
                  icon={<Shield />}
                  iconTone="category-3"
                  title="Legal vendor review"
                  detail="Checking DPA & warranty clauses"
                  status="running"
                />
              </>
            ) : (
              <ProcessTimeline
                ticks={["0m", "2m", "4m", "6m", "8m", "Now"]}
                elapsedLabel="8m 42s"
                legend={[
                  { label: "Reads", tone: "info" },
                  { label: "Checks", tone: "category-7" },
                  { label: "Human gate", tone: "warning" },
                  { label: "AI", tone: "category-3" },
                  { label: "Verified", tone: "success" },
                ]}
                rows={[
                  {
                    id: "receiving",
                    title: "Warehouse receiving",
                    detail: "Done · 3 pallets verified",
                    status: "done",
                    segments: [
                      { id: "r1", startPercent: 0, widthPercent: 16, tone: "info", label: "Reads" },
                      { id: "r2", startPercent: 18, widthPercent: 22, tone: "category-7", label: "Checks" },
                      { id: "r3", startPercent: 42, widthPercent: 12, tone: "success", label: "Verified" },
                    ],
                  },
                  {
                    id: "finance",
                    title: "Finance sign-off",
                    detail: "Waiting on M. Weber",
                    status: "attention",
                    segments: [
                      { id: "f1", startPercent: 8, widthPercent: 18, tone: "info", label: "Reads" },
                      { id: "f2", startPercent: 28, widthPercent: 54, tone: "warning", label: "Human gate" },
                    ],
                  },
                  {
                    id: "legal",
                    title: "Legal vendor review",
                    detail: "Checking DPA clauses",
                    status: "running",
                    segments: [
                      { id: "l1", startPercent: 8, widthPercent: 20, tone: "category-3", label: "AI" },
                      { id: "l2", startPercent: 30, widthPercent: 60, tone: "category-7", label: "Checks" },
                    ],
                  },
                ]}
              />
            )}
          </ProcessBranch>
        </ProcessGroup>

        <ProcessGroup
          monogram="I"
          tone="neutral"
          title="Inventory"
          summary="Nothing runs"
        />
      </ProcessCard>
    </ProcessSection>
  )
}

function AccountingModuleSurface({
  onSelectPeriodTab,
}: {
  onSelectPeriodTab?: () => void
}) {
  const { t } = useTranslation()
  const navigation = accountingWorkspaceNavigation(t)
  const tabs: ModuleTab[] = [...navigation.workspaces, ...(navigation.overflow ?? [])].flatMap(
    (workspace) =>
      workspace.tabIds.map((id) => ({
        id,
        label:
          id === "dashboard"
            ? "Overview"
            : id
                .split("-")
                .map((word) => word[0]!.toUpperCase() + word.slice(1))
                .join(" "),
        type: "custom",
      })),
  )
  const [activeTab, setActiveTab] = useState("period-close")

  return (
    <div className="space-y-4">
      <DashboardHeader
        title="Accounting"
        description="Financial overview, reconciliations, and month-end close"
      />
      <Tabs
        value={activeTab}
        onValueChange={(next) => {
          setActiveTab(next)
          if (next === "period-close") onSelectPeriodTab?.()
        }}
        className="flex flex-col"
      >
        <WorkspaceNav
          moduleId="accounting"
          tabs={tabs}
          config={navigation}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          hrefForTab={(id) => `/dashboard-preview?module=accounting&tab=${id}`}
        />
        <TabsContent value="period-close" className="mt-4">
          <PeriodCloseChecklist
            organizationId={1n}
            companyId={1n}
            companyLabel="Lumière AG · Main Entity"
            fiscalYears={SAMPLE_FISCAL_YEARS}
            accountPeriods={SAMPLE_PERIODS}
            moves={SAMPLE_MOVES}
            bankStatements={SAMPLE_BANK_STATEMENTS}
            bankStatementLines={SAMPLE_BANK_LINES}
            financialReports={SAMPLE_FINANCIAL_REPORTS}
            onNavigateToTab={setActiveTab}
          />
        </TabsContent>
        {tabs
          .filter((tab) => tab.id !== "period-close")
          .map((tab) => (
            <TabsContent key={tab.id} value={tab.id} className="mt-4">
              <div className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) text-sm text-muted-foreground">
                Previewing <strong className="text-foreground">{tab.label}</strong> tab — switch back to{" "}
                <button
                  type="button"
                  className="text-primary underline underline-offset-4"
                  onClick={() => setActiveTab("period-close")}
                >
                  Period Close
                </button>{" "}
                to inspect the ProcessTree checklist.
              </div>
            </TabsContent>
          ))}
      </Tabs>
    </div>
  )
}

/** Full Lumière workspace shell preview rendering live Wave 1 module components in situ. */
export function DashboardPreviewClient() {
  const config = dashboardConfigs.sales
  const [darkMode, setDarkMode] = useState(true)
  const [page, setPage] = useState<PreviewPage>("accounting")
  const [assistantOpen, setAssistantOpen] = useState(true)
  const [plan, setPlan] = useState<ReviewedPlanCardData>(() => initialSamplePlan())

  const handleSelectChoice = (stepId: string, candidateId: string) => {
    setPlan((prev) => ({
      ...prev,
      status: "awaiting_approval",
      steps: prev.steps.map((step) =>
        step.stepId === stepId
          ? { ...step, status: "awaiting_approval", selectedCandidateId: candidateId }
          : step,
      ),
    }))
  }

  const handleApproveStep = (stepId: string) => {
    setPlan((prev) => ({
      ...prev,
      status: "approved",
      steps: prev.steps.map((step) =>
        step.stepId === stepId ? { ...step, status: "approved" } : step,
      ),
    }))
  }

  const handleExecuteStep = () => {
    setPlan((prev) => ({
      ...prev,
      status: "completed",
      currentStepIndex: prev.steps.length - 1,
      steps: prev.steps.map((step) => ({ ...step, status: "completed" })),
    }))
  }

  return (
    <div
      data-preview-mode={darkMode ? "dark" : "light"}
      className={darkMode ? "dark min-h-screen bg-background text-foreground" : "min-h-screen bg-background text-foreground"}
    >
      <RBACProvider useDefaultFixtures>
        <WorkspaceProfileProvider value="finance-alpha">
          <DashboardWorkspace
            onOpenSearch={() => {}}
            userProfile={{ name: "Kevin Tivert", email: "finance@lumiere.ch" }}
            sidebar={<DashboardSidebar onOpenAIChat={() => setAssistantOpen((prev) => !prev)} />}
            headerTools={
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs" role="tablist" aria-label="Module page preview">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={page === "accounting"}
                    data-testid="preview-tab-accounting"
                    onClick={() => setPage("accounting")}
                    className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${page === "accounting" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    Accounting
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={page === "overview"}
                    data-testid="preview-tab-overview"
                    onClick={() => setPage("overview")}
                    className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${page === "overview" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    Overview
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={page === "workflows"}
                    data-testid="preview-tab-workflows"
                    onClick={() => setPage("workflows")}
                    className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${page === "workflows" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    Workflows
                  </button>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAssistantOpen((prev) => !prev)}
                  data-testid="preview-assistant-toggle"
                >
                  {assistantOpen ? (
                    <>
                      <PanelRightClose className="mr-1.5 size-3.5" aria-hidden="true" />
                      Hide AI dock
                    </>
                  ) : (
                    <>
                      <PanelRightOpen className="mr-1.5 size-3.5" aria-hidden="true" />
                      AI dock
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDarkMode((prev) => !prev)}
                  data-testid="preview-theme-toggle"
                >
                  {darkMode ? (
                    <>
                      <Sun className="mr-1.5 size-3.5" aria-hidden="true" />
                      Light
                    </>
                  ) : (
                    <>
                      <Moon className="mr-1.5 size-3.5" aria-hidden="true" />
                      Dark
                    </>
                  )}
                </Button>
              </div>
            }
          >
            <div
              className="grid gap-(--section-gap) lg:grid-cols-12 items-start"
              data-testid="process-tree-preview-gallery"
            >
              <div className={assistantOpen ? "lg:col-span-8 min-w-0 space-y-(--section-gap)" : "lg:col-span-12 min-w-0 space-y-(--section-gap)"}>
                {page === "accounting" ? <AccountingModuleSurface /> : null}

                {page === "overview" ? (
                  <div className="space-y-(--section-gap)">
                    <DashboardHeader
                      title="Overview"
                      description="Company health, open finance work, and live operational queues"
                    />
                    <OwnerControlLoop
                      overdueInvoices={0}
                      unreconciledPayments={2}
                      lowStockProducts={9}
                      pendingMessageApprovals={0}
                      draftBills={3}
                      expenseApprovals={1}
                      companyReady
                    />
                    <DashboardGrid sections={config.sections} />
                  </div>
                ) : null}

                {page === "workflows" ? (
                  <div className="space-y-(--section-gap)">
                    <DashboardHeader
                      title="Workflows & AI Harness"
                      description="Live execution traces, parallel timelines, and AI run observations"
                    />
                    <WorkflowExecutionTrace
                      versionName="PO CapEx Approval v3"
                      design={{
                        layout: [],
                        purchase_gate: null,
                        sales_shortage: false,
                        record_event: false,
                        schedule: null,
                        steps: [
                          { ...makeStep("Condition", "po_check"), name: "Budget & 3-Way Match" },
                          { ...makeStep("Approval", "parallel_review"), name: "Finance & Legal Sign-off", parallel_role_ids: [2, 3] },
                        ],
                      } satisfies Design}
                      instance={{
                        id: 819,
                        organizationId: 1,
                        companyId: 1,
                        workflowVersionId: 3,
                        revision: 3,
                        state: { tag: "Active" },
                        activeTokenCount: 2,
                        startedAt: "2026-12-30T09:00:00Z",
                      }}
                      nodes={[
                        { organizationId: 1, companyId: 1, workflowVersionId: 3, nodeKey: "po_check", name: "Budget & 3-Way Match" },
                        { organizationId: 1, companyId: 1, workflowVersionId: 3, nodeKey: "parallel_review", name: "Finance & Legal Sign-off" },
                      ]}
                      edges={[]}
                      events={[
                        {
                          organizationId: 1,
                          companyId: 1,
                          workflowVersionId: 3,
                          instanceId: 819,
                          priorRevision: 0,
                          nextRevision: 1,
                          priorNodeKey: "start",
                          nextNodeKey: "po_check",
                          commandKindTag: "Start",
                          recordedAt: "2026-12-30T09:00:00Z",
                        },
                        {
                          organizationId: 1,
                          companyId: 1,
                          workflowVersionId: 3,
                          instanceId: 819,
                          priorRevision: 1,
                          nextRevision: 2,
                          priorNodeKey: "po_check",
                          nextNodeKey: "parallel_review",
                          commandKindTag: "Branch",
                          conditionResult: true,
                          recordedAt: "2026-12-30T09:02:15Z",
                        },
                        {
                          organizationId: 1,
                          companyId: 1,
                          workflowVersionId: 3,
                          instanceId: 819,
                          priorRevision: 2,
                          nextRevision: 3,
                          priorNodeKey: "parallel_review:role:0",
                          nextNodeKey: "parallel_review:join",
                          commandKindTag: "HumanDecision",
                          recordedAt: "2026-12-30T09:06:40Z",
                        },
                      ]}
                    />
                    <RunObservation
                      observation={{
                        status: "success",
                        data: {
                          runId: 412,
                          status: "Completed",
                          stepCount: 3,
                          tokensUsed: 4820,
                          answerOutcome: { released: true, withholdReason: null, repairAttempts: 0 },
                          contributionIds: [],
                          claimIds: [],
                          economics: null,
                          transcript: [
                            {
                              id: 1,
                              stepNo: 1,
                              toolName: "query_account_moves",
                              inputHash: "sha256:9a2f...c1",
                              resultSummary: "Loaded 19 December vendor bills for company #1",
                              outputRowCount: 19,
                              durationMs: 420,
                              error: false,
                            },
                            {
                              id: 2,
                              stepNo: 2,
                              toolName: "verify_three_way_match",
                              inputHash: "sha256:3d18...e4",
                              resultSummary: "Matched 18 bills within CHF 0.00 tolerance · 1 variance flagged",
                              outputRowCount: 1,
                              durationMs: 1180,
                              error: false,
                            },
                            {
                              id: 3,
                              stepNo: 3,
                              toolName: "propose_reviewed_plan",
                              inputHash: "sha256:7b40...92",
                              resultSummary: "Prepared checkpointed posting plan #plan_01J9X48",
                              outputRowCount: 1,
                              durationMs: 640,
                              error: false,
                            },
                          ],
                        },
                      }}
                    />
                    <WorkflowsPreview />
                  </div>
                ) : null}
              </div>

              {assistantOpen ? (
                <aside
                  aria-label="AI Assistant Reviewed Plan"
                  className="lg:col-span-4 lg:sticky lg:top-16 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto min-w-0 space-y-3 rounded-(--panel-radius) border border-border bg-card/50 p-(--panel-padding)"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-foreground">AI Assistant</h2>
                      <p className="text-xs text-muted-foreground">Active reviewed plan · checkpointed</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setPlan(initialSamplePlan())}
                    >
                      Reset
                    </Button>
                  </div>
                  <ReviewedPlanCard
                    plan={plan}
                    onSelectChoice={handleSelectChoice}
                    onApproveStep={handleApproveStep}
                    onExecuteStep={handleExecuteStep}
                    onCancelPlan={() =>
                      setPlan((prev) => ({
                        ...prev,
                        status: "cancelled",
                        cancellationReason: "Cancelled in preview",
                      }))
                    }
                  />
                </aside>
              ) : null}
            </div>
          </DashboardWorkspace>
        </WorkspaceProfileProvider>
      </RBACProvider>
    </div>
  )
}
