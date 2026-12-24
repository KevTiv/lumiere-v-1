"use client"

import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { Tabs, TabsContent } from "@lumiere/ui/components/tabs"
import { WorkspaceNav } from "@lumiere/ui/pages/workspace-nav"
import type { ModuleTab } from "@lumiere/ui/lib/module-types"
import { moduleTabHref } from "@lumiere/ui/lib/workspace-navigation"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useCalendarTimezone } from "@/lib/use-calendar-timezone"
import { DashboardHeader } from "@lumiere/ui"

import { ReportAnalysisPanel } from "./report-analysis-panel"
import { FinanceReviewPanel } from "./finance-review-panel"
import { ReportComposerPanel } from "./report-composer-panel"
import { LowStockPanel } from "./low-stock-panel"
import { RedActionDraftPanel } from "./red-action-draft-panel"
import { EvidenceReviewerPanel } from "./evidence-reviewer-panel"
import { RunLifecyclePanel } from "./run-lifecycle-panel"
import { savedLifecycleRun } from "./run-lifecycle"
import { PlatformAiProfilePanel } from "./platform-ai-profile-panel"
import { SearchIndexingPanel } from "./search-indexing-panel"
import { TenantPrivacyPanel } from "./tenant-privacy-panel"

interface AiHarnessClientProps {
  organizationId: bigint
  companies: Record<string, unknown>[]
  canManagePlatformProfile?: boolean
  canManageTenantPrivacy?: boolean
}

export function AiHarnessClient({
  organizationId,
  companies,
  canManagePlatformProfile = false,
  canManageTenantPrivacy = false,
}: AiHarnessClientProps) {
  const { t } = useTranslation()
  const calendarTimezone = useCalendarTimezone()
  const searchParams = useSearchParams()
  const savedRun = savedLifecycleRun(searchParams)
  const tabs: ModuleTab[] = [
    { id: "report-composer", label: t("aiHarness.tabs.reportComposer"), type: "custom" },
    { id: "report-analysis", label: t("aiHarness.reportAnalysis.title"), type: "custom" },
    { id: "finance-reviews", label: t("aiHarness.finance.title"), type: "custom" },
    { id: "low-stock", label: t("aiHarness.tabs.lowStock"), type: "custom" },
    { id: "red-action-drafts", label: t("aiHarness.tabs.redActionDrafts"), type: "custom" },
    { id: "run-lifecycle", label: t("aiHarness.tabs.runLifecycle"), type: "custom" },
    { id: "evidence-reviewer", label: t("aiHarness.tabs.evidenceReviewer"), type: "custom" },
    { id: "search-indexing", label: t("aiHarness.searchIndex.title"), type: "custom" },
  ]
  if (canManagePlatformProfile) tabs.push({ id: "ai-profile", label: t("aiHarness.platformProfile.tab"), type: "custom" })
  if (canManageTenantPrivacy) tabs.push({ id: "tenant-privacy", label: t("aiHarness.tenantPrivacy.tab", { defaultValue: "Tenant privacy" }), type: "custom" })
  const defaultTab = searchParams.has("runId") ? "evidence-reviewer" : "report-composer"
  const { activeTab: tab, setActiveTab: setTab } = useModuleTab(defaultTab, tabs.map(({ id }) => id))

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DashboardHeader title={t("aiHarness.title")} description={t("aiHarness.description")} />
      <Tabs value={tab} onValueChange={setTab} className="flex min-w-0 flex-col gap-(--section-gap)">
        <WorkspaceNav
          moduleId="ai-harness"
          tabs={tabs}
          activeTab={tab}
          onTabChange={setTab}
          hrefForTab={(id) => moduleTabHref("/ai-harness", searchParams.toString(), id, defaultTab)}
          config={{
            label: t("aiHarness.title"),
            workspaces: [
              { id: "reports", label: t("nav.reports"), tabIds: ["report-composer", "report-analysis"] },
              { id: "reviews", label: t("aiHarness.groups.reviews", { defaultValue: "Reviews" }), tabIds: ["finance-reviews", "low-stock", "red-action-drafts"] },
              { id: "inspection", label: t("aiHarness.groups.inspection", { defaultValue: "Runs and evidence" }), tabIds: ["run-lifecycle", "evidence-reviewer"] },
            ],
            overflowLabel: t("modules.workspaces.more"),
            overflow: [{ id: "tools", label: t("aiHarness.groups.tools", { defaultValue: "Tools" }), tabIds: ["search-indexing", "ai-profile", "tenant-privacy"] }],
          }}
        />

        {canManagePlatformProfile ? <TabsContent value="ai-profile"><PlatformAiProfilePanel organizationId={organizationId} /></TabsContent> : null}
        {canManageTenantPrivacy ? <TabsContent value="tenant-privacy"><TenantPrivacyPanel key={String(organizationId)} organizationId={String(organizationId)} companies={companies} /></TabsContent> : null}

        <TabsContent value="finance-reviews">
          <FinanceReviewPanel organizationId={organizationId} companies={companies} savedRun={savedRun} />
        </TabsContent>

        <TabsContent value="report-analysis">
          <ReportAnalysisPanel organizationId={organizationId} companies={companies} savedRun={savedRun} />
        </TabsContent>

        <TabsContent value="report-composer">
          <ReportComposerPanel
            organizationId={organizationId}
            companies={companies}
          />
        </TabsContent>

        <TabsContent value="low-stock">
          <LowStockPanel
            organizationId={organizationId}
            companies={companies}
          />
        </TabsContent>

        <TabsContent value="red-action-drafts">
          <RedActionDraftPanel companies={companies} />
        </TabsContent>

        <TabsContent value="evidence-reviewer">
          <EvidenceReviewerPanel companies={companies} />
        </TabsContent>

        <TabsContent value="run-lifecycle">
          <RunLifecyclePanel
            key={savedRun ? `${savedRun.companyId}:${savedRun.runId}` : "history"}
            companies={companies}
            timeZone={calendarTimezone.timeZone}
            savedRun={savedRun}
          />
        </TabsContent>
        <TabsContent value="search-indexing">
          <SearchIndexingPanel companies={companies} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

export function CompanyDataError({ status, message }: { status: string; message: string }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader title={t("aiHarness.title")} description={t("aiHarness.description")} />
      <div className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground">
        {t("aiHarness.companyDataError", { status, message })}
      </div>
    </div>
  )
}
