"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader, useRBAC } from "@lumiere/ui"
import { buttonVariants } from "@lumiere/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lumiere/ui/components/card"
import { Tabs, TabsContent } from "@lumiere/ui/components/tabs"
import { WorkspaceNav } from "@lumiere/ui/pages/workspace-nav"
import type { ModuleTab } from "@lumiere/ui/lib/module-types"
import { moduleTabHref } from "@lumiere/ui/lib/workspace-navigation"
import { useModuleTab } from "@/hooks/use-module-tab"
import { useCalendarTimezone } from "@/lib/use-calendar-timezone"
import {
  ArrowRight,
  BarChart3,
  CheckSquare,
  PackageSearch,
  Settings2,
} from "lucide-react"

import { EvidenceReviewerPanel } from "./evidence-reviewer-panel"
import { RunLifecyclePanel } from "./run-lifecycle-panel"
import { savedLifecycleRun } from "./run-lifecycle"
import { SavedRunObservation } from "./run-observation-panel"
import { PlatformAiProfilePanel } from "./platform-ai-profile-panel"
import { SearchIndexingPanel } from "./search-indexing-panel"
import { TenantPrivacyPanel } from "./tenant-privacy-panel"

interface AiHarnessClientProps {
  organizationId: bigint
  companies: Record<string, unknown>[]
  canManagePlatformProfile?: boolean
  canManageTenantPrivacy?: boolean
}

const LEGACY_BUSINESS_DESTINATIONS: Record<
  string,
  {
    href: string
    moduleKey: string
    defaultModule: string
    descriptionKey: string
    defaultDescription: string
  }
> = {
  "report-composer": {
    href: "/reports?tab=report-composer",
    moduleKey: "aiHarness.decomposed.reports.title",
    defaultModule: "Reports",
    descriptionKey: "aiHarness.decomposed.reports.description",
    defaultDescription:
      "Report composer, report analysis, and finance reviews now live inside Reports.",
  },
  "report-analysis": {
    href: "/reports?tab=report-analysis",
    moduleKey: "aiHarness.decomposed.reports.title",
    defaultModule: "Reports",
    descriptionKey: "aiHarness.decomposed.reports.description",
    defaultDescription:
      "Report composer, report analysis, and finance reviews now live inside Reports.",
  },
  "finance-reviews": {
    href: "/reports?tab=finance-reviews",
    moduleKey: "aiHarness.decomposed.reports.title",
    defaultModule: "Reports",
    descriptionKey: "aiHarness.decomposed.reports.description",
    defaultDescription:
      "Report composer, report analysis, and finance reviews now live inside Reports.",
  },
  "low-stock": {
    href: "/inventory?tab=ai-low-stock",
    moduleKey: "aiHarness.decomposed.inventory.title",
    defaultModule: "Inventory",
    descriptionKey: "aiHarness.decomposed.inventory.description",
    defaultDescription: "Low stock AI review now lives inside Inventory.",
  },
  "red-action-drafts": {
    href: "/approvals?view=ai-drafts",
    moduleKey: "aiHarness.decomposed.approvals.title",
    defaultModule: "Approvals",
    descriptionKey: "aiHarness.decomposed.approvals.description",
    defaultDescription:
      "AI drafts review now lives alongside approval requests inside Approvals.",
  },
}

export function AiHarnessClient({
  organizationId,
  companies,
  canManagePlatformProfile = false,
  canManageTenantPrivacy = false,
}: AiHarnessClientProps) {
  const { t } = useTranslation()
  const { isAdmin, checkPermission, permissionsReady } = useRBAC()
  const calendarTimezone = useCalendarTimezone()
  const searchParams = useSearchParams()
  const savedRun = savedLifecycleRun(searchParams)
  const requestedTab = searchParams.get("tab") ?? ""
  const legacyDestination = LEGACY_BUSINESS_DESTINATIONS[requestedTab]

  const canViewAdminDiagnostics =
    permissionsReady &&
    (isAdmin() ||
      checkPermission("organization", "write").allowed ||
      canManagePlatformProfile ||
      canManageTenantPrivacy)

  const adminTabs: ModuleTab[] = [
    { id: "run-lifecycle", label: t("aiHarness.tabs.runLifecycle"), type: "custom" },
    { id: "evidence-reviewer", label: t("aiHarness.tabs.evidenceReviewer"), type: "custom" },
    { id: "search-indexing", label: t("aiHarness.searchIndex.title"), type: "custom" },
  ]
  if (canManagePlatformProfile) {
    adminTabs.push({ id: "ai-profile", label: t("aiHarness.platformProfile.tab"), type: "custom" })
  }
  if (canManageTenantPrivacy) {
    adminTabs.push({
      id: "tenant-privacy",
      label: t("aiHarness.tenantPrivacy.tab", { defaultValue: "Tenant privacy" }),
      type: "custom",
    })
  }

  const defaultTab = searchParams.has("runId") ? "evidence-reviewer" : "run-lifecycle"
  const { activeTab: tab, setActiveTab: setTab } = useModuleTab(
    defaultTab,
    adminTabs.map(({ id }) => id),
  )

  const destinationCards = [
    {
      id: "reports",
      icon: BarChart3,
      title: t("aiHarness.decomposed.reports.title", { defaultValue: "Reports & finance reviews" }),
      description: t("aiHarness.decomposed.reports.description", {
        defaultValue:
          "Report composer, report analysis, and finance reviews now live inside Reports.",
      }),
      links: [
        {
          href: "/reports?tab=report-composer",
          label: t("aiHarness.tabs.reportComposer"),
        },
        {
          href: "/reports?tab=report-analysis",
          label: t("aiHarness.reportAnalysis.title"),
        },
        {
          href: "/reports?tab=finance-reviews",
          label: t("aiHarness.finance.title"),
        },
      ],
    },
    {
      id: "inventory",
      icon: PackageSearch,
      title: t("aiHarness.decomposed.inventory.title", { defaultValue: "Inventory low stock review" }),
      description: t("aiHarness.decomposed.inventory.description", {
        defaultValue: "Low stock AI review now lives inside Inventory.",
      }),
      links: [
        {
          href: "/inventory?tab=ai-low-stock",
          label: t("aiHarness.tabs.lowStock"),
        },
      ],
    },
    {
      id: "approvals",
      icon: CheckSquare,
      title: t("aiHarness.decomposed.approvals.title", { defaultValue: "AI drafts in Approvals" }),
      description: t("aiHarness.decomposed.approvals.description", {
        defaultValue:
          "Review pending AI-proposed drafts alongside workflow approval requests in Approvals.",
      }),
      links: [
        {
          href: "/approvals?view=ai-drafts",
          label: t("aiHarness.decomposed.approvals.action", { defaultValue: "Open AI drafts" }),
        },
      ],
    },
    ...(canViewAdminDiagnostics
      ? [
          {
            id: "settings",
            icon: Settings2,
            title: t("aiHarness.decomposed.settings.title", {
              defaultValue: "AI operations in Settings",
            }),
            description: t("aiHarness.decomposed.settings.description", {
              defaultValue:
                "Runs, evidence review, search indexing, AI profile, and tenant privacy live in Settings for administrators.",
            }),
            links: [
              {
                href: "/settings?section=ai-runs",
                label: t("aiHarness.tabs.runLifecycle"),
              },
              {
                href: "/settings?section=ai-evidence",
                label: t("aiHarness.tabs.evidenceReviewer"),
              },
              {
                href: "/settings?section=ai-search-index",
                label: t("aiHarness.searchIndex.title"),
              },
              ...(canManageTenantPrivacy
                ? [
                    {
                      href: "/settings?section=tenant-privacy",
                      label: t("aiHarness.tenantPrivacy.tab", { defaultValue: "Tenant privacy" }),
                    },
                  ]
                : []),
              ...(canManagePlatformProfile
                ? [
                    {
                      href: "/settings?section=ai-profile",
                      label: t("aiHarness.platformProfile.tab"),
                    },
                  ]
                : []),
            ],
          },
        ]
      : []),
  ]

  return (
    <div className="flex min-w-0 flex-col gap-(--group-gap)">
      <DashboardHeader
        title={t("aiHarness.title")}
        description={t("aiHarness.decomposed.subtitle", {
          defaultValue:
            "AI tools now live inside the workspaces where you use them, and admin diagnostics live in Settings.",
        })}
      />

      {legacyDestination ? (
        <Card data-testid="ai-harness-moved-banner">
          <CardHeader>
            <CardTitle className="text-base">
              {t("aiHarness.decomposed.movedTitle", {
                defaultValue: "This tool moved to {{destination}}",
                destination: t(legacyDestination.moduleKey, {
                  defaultValue: legacyDestination.defaultModule,
                }),
              })}
            </CardTitle>
            <CardDescription>
              {t(legacyDestination.descriptionKey, {
                defaultValue: legacyDestination.defaultDescription,
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div>
              <Link
                href={
                  savedRun
                    ? `${legacyDestination.href}&companyId=${savedRun.companyId}&runId=${savedRun.runId}`
                    : legacyDestination.href
                }
                className={buttonVariants({ size: "sm" })}
              >
                {t("aiHarness.decomposed.openCanonical", { defaultValue: "Open in workspace" })}
                <ArrowRight className="ml-1.5 h-4 w-4" aria-hidden />
              </Link>
            </div>
            {savedRun ? (
              <SavedRunObservation
                key={`${savedRun.companyId}:${savedRun.runId}`}
                companyId={savedRun.companyId}
                runId={savedRun.runId}
              />
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-3 md:grid-cols-2" data-testid="ai-harness-destinations">
        {destinationCards.map((card) => {
          const Icon = card.icon
          return (
            <Card key={card.id}>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <CardTitle className="text-base">{card.title}</CardTitle>
                </div>
                <CardDescription>{card.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {card.links.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    {item.label}
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden />
                  </Link>
                ))}
              </CardContent>
            </Card>
          )
        })}
      </div>

      {canViewAdminDiagnostics ? (
        <section className="space-y-(--section-gap) border-t border-divider pt-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold tracking-tight">
              {t("aiHarness.decomposed.adminDiagnosticsTitle", {
                defaultValue: "Admin diagnostics",
              })}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t("aiHarness.decomposed.adminDiagnosticsDescription", {
                defaultValue:
                  "These diagnostic views are also available under Settings for organization administrators.",
              })}
            </p>
          </div>
          <Tabs
            value={tab}
            onValueChange={setTab}
            className="flex min-w-0 flex-col gap-(--section-gap)"
          >
            <WorkspaceNav
              moduleId="ai-harness"
              tabs={adminTabs}
              activeTab={tab}
              onTabChange={setTab}
              hrefForTab={(id) =>
                moduleTabHref("/ai-harness", searchParams.toString(), id, defaultTab)
              }
              config={{
                label: t("aiHarness.decomposed.adminDiagnosticsTitle", {
                  defaultValue: "Admin diagnostics",
                }),
                workspaces: [
                  {
                    id: "inspection",
                    label: t("aiHarness.groups.inspection", { defaultValue: "Runs and evidence" }),
                    tabIds: ["run-lifecycle", "evidence-reviewer"],
                  },
                  {
                    id: "tools",
                    label: t("aiHarness.groups.tools", { defaultValue: "Tools" }),
                    tabIds: ["search-indexing", "ai-profile", "tenant-privacy"],
                  },
                ],
              }}
            />

            {canManagePlatformProfile ? (
              <TabsContent value="ai-profile">
                <PlatformAiProfilePanel organizationId={organizationId} />
              </TabsContent>
            ) : null}
            {canManageTenantPrivacy ? (
              <TabsContent value="tenant-privacy">
                <TenantPrivacyPanel
                  key={String(organizationId)}
                  organizationId={String(organizationId)}
                  companies={companies}
                />
              </TabsContent>
            ) : null}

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
        </section>
      ) : null}
    </div>
  )
}

export function CompanyDataError({ status, message }: { status: string; message: string }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="min-w-0 space-y-(--group-gap)">
      <DashboardHeader title={t("aiHarness.title")} description={t("aiHarness.description")} />
      <div className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/10 p-(--panel-padding) text-sm text-foreground">
        {t("aiHarness.companyDataError", { status, message })}
      </div>
    </div>
  )
}
