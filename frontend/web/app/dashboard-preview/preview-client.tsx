"use client"

import { useState } from "react"
import { FileText, Landmark, Lock, Receipt, Shield, Sparkles, Truck } from "lucide-react"
import {
  Button,
  DashboardGrid,
  DashboardHeader,
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessSection,
  ProcessStep,
  ProcessTimeline,
  ProcessViewToggle,
  type ProcessViewMode,
} from "@lumiere/ui"
import { dashboardConfigs } from "@/lib/dashboard-config"

function ProcessTreePreviewGallery() {
  const [workflowView, setWorkflowView] = useState<ProcessViewMode>("tree")
  const [bankMatched, setBankMatched] = useState(false)

  const closeReadyCount = bankMatched ? 3 : 2
  const stillOpen = bankMatched ? "VAT return & lock" : "Bank reconciliation, VAT return & lock"

  return (
    <ProcessSection
      title="ProcessTree & ProcessTimeline Preview"
      meta="Sample operational workflows · interactive"
      testId="process-tree-preview-gallery"
    >
      <ProcessCard>
        <ProcessGroup
          monogram="A"
          tone="category-1"
          title="Accounting"
          summary={bankMatched ? "1 step open in Dec close" : "2 steps open in Dec close"}
          defaultOpen
        >
          <ProcessBranch
            title="Close December 2026"
            summary={`${closeReadyCount} of 4 ready, still open: ${stillOpen}`}
          >
            <ProcessStep
              icon={<FileText />}
              iconTone="category-4"
              title="Draft journals"
              detail="42 entries posted"
              status="done"
            />
            <ProcessStep
              icon={<Landmark />}
              iconTone="category-1"
              title="Bank reconciliation"
              detail={bankMatched ? "UBS Operating 100% matched" : "14 unmatched statement lines"}
              status={bankMatched ? "done" : "attention"}
              statusLabel={bankMatched ? "Done" : "Review"}
              defaultOpen={!bankMatched}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {bankMatched
                    ? "All 14 lines reconciled and verified."
                    : "12 exact invoice reference matches and 2 fee rules ready to apply."}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={bankMatched ? "outline" : "default"}
                  onClick={() => setBankMatched((prev) => !prev)}
                >
                  {bankMatched ? "Reset sample" : "Reconcile 14 lines"}
                </Button>
              </div>
            </ProcessStep>
            <ProcessStep
              icon={<Receipt />}
              iconTone="category-5"
              title="Vendor bills"
              detail="19 bills validated"
              status="done"
            />
            <ProcessStep
              icon={<Lock />}
              iconTone={bankMatched ? "success" : "destructive"}
              title="VAT return & lock"
              detail={bankMatched ? "Ready to generate return" : "Waiting on bank reconciliation"}
              status={bankMatched ? "attention" : "blocked"}
              statusLabel={bankMatched ? "Ready" : "Blocked"}
            />
          </ProcessBranch>
        </ProcessGroup>

        <ProcessGroup
          monogram="P"
          tone="category-3"
          title="Workflows · CapEx Approval"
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

/** The server page owns admission; interactive sample widgets stay client-owned. */
export function DashboardPreviewClient() {
  const config = dashboardConfigs.sales
  return (
    <main className="mx-auto max-w-7xl space-y-6 p-8">
      <DashboardHeader title={config.title} description="Local preview · sample data" />
      <ProcessTreePreviewGallery />
      <DashboardGrid sections={config.sections} />
    </main>
  )
}
