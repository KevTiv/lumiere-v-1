"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { DashboardHeader, useRBAC } from "@lumiere/ui"
import { cn } from "@lumiere/ui/lib/utils"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { OperationalPageComposition } from "./operational-page-composition"
import { WorkBoardWorkspace } from "./work-board/work-board-workspace"
import { dailyWorkHref } from "./daily-work-navigation"
import { DailyWorkSources } from "./daily-work-sources"

export function TasksModeTabs({
  activeMode,
  showProjectTasks = true,
}: {
  activeMode: "my-work" | "projects"
  showProjectTasks?: boolean
}) {
  const { t } = useTranslation()
  if (!showProjectTasks && activeMode === "my-work") return null
  return (
    <nav
      aria-label={t("tasks.page.title")}
      className={cn(workspaceStyles.workspaceNav, "border-b border-border pb-2")}
      data-ui="workspace-nav"
      data-testid="tasks-mode-tabs"
    >
      <Link
        href="/tasks"
        aria-current={activeMode === "my-work" ? "page" : undefined}
        data-testid="tasks-mode-tab-my-work"
        className={cn(
          workspaceStyles.workspaceLink,
          activeMode === "my-work" && workspaceStyles.workspaceLinkActive,
        )}
      >
        {t("nav.tasks", { defaultValue: "My work" })}
      </Link>
      {showProjectTasks ? (
        <Link
          href="/tasks?source=projects"
          aria-current={activeMode === "projects" ? "page" : undefined}
          data-testid="tasks-mode-tab-projects"
          className={cn(
            workspaceStyles.workspaceLink,
            activeMode === "projects" && workspaceStyles.workspaceLinkActive,
          )}
        >
          {t("workBoard.projectTasks", { defaultValue: "Project tasks" })}
        </Link>
      ) : null}
    </nav>
  )
}

/** Both entry points render the same authorized work adapters and command review. */
export function DailyWorkWorkspace({
  organizationId,
  summary = false,
}: {
  organizationId: number
  summary?: boolean
}) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const params = useSearchParams()
  const { target: compositionTarget, slot: compositionSlot } =
    usePageCompositionActionSlot()
  const canReadProjects =
    permissionsReady !== false &&
    checkPermission("module:projects", "read").allowed
  return (
    <section
      className="min-w-0 space-y-4"
      data-testid={summary ? "overview-finance-work" : "daily-work"}
    >
      {summary ? (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight">
                {t("workBoard.title")}
              </h2>
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                title={t("workspace.dailyWork.liveHint", {
                  defaultValue: "Live queue reflecting current assignments for the active company.",
                })}
              >
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {t("common.live", { defaultValue: "Live" })}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              {t("workspace.dailyWork.description", {
                defaultValue:
                  "Review workflow assignments and record follow-ups. Business approvals are completed separately from follow-ups.",
              })}
            </p>
          </div>
          {summary && (
            <Link
              href={dailyWorkHref(params)}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {t("workspace.actions.openMyWork", {
                defaultValue: "Open my work",
              })}
            </Link>
          )}
        </header>
      ) : (
        <>
          <DashboardHeader
            title={t("workBoard.title")}
            secondaryAction={compositionSlot}
            description={t("workspace.dailyWork.shortDescription", {
              defaultValue: "Review your assignments and record follow-ups.",
            })}
          />
          <TasksModeTabs activeMode="my-work" showProjectTasks={canReadProjects} />
        </>
      )}
      <OperationalPageComposition
        moduleId="tasks"
        title={t("workBoard.title")}
        actionTarget={compositionTarget}
        active={!summary}
      >
        <div className="min-w-0 space-y-4">
          {!summary ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                title={t("workspace.dailyWork.liveHint", {
                  defaultValue: "Live queue reflecting current assignments for the active company.",
                })}
              >
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {t("common.live", { defaultValue: "Live" })}
              </span>
            </div>
          ) : null}
          <WorkBoardWorkspace
            organizationId={organizationId}
            initialView="mine"
            defaultLayout="list"
            embedded
          />
          <DailyWorkSources organizationId={organizationId} summary={summary} />
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t("workspace.dailyWork.help", {
                defaultValue: "How this inbox works",
              })}
            </summary>
            <div className="mt-3 max-w-3xl space-y-2">
              {!summary && <p>{t("workspace.dailyWork.description")}</p>}
              <p className="text-xs text-muted-foreground">
                {t("workspace.dailyWork.viewsHint", {
                  defaultValue:
                    "Mine shows your assignments. Eligible includes work available to your role; Available shows unclaimed workflow work or unassigned follow-ups. Counts describe only loaded records.",
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("workspace.dailyWork.coverage", {
                  defaultValue:
                    "Workflow assignments cover Accounting, Sales, Purchasing and Expenses. Other queues show loaded CRM follow-ups, subscriptions due to bill and company report schedules you can access.",
                })}
              </p>
            </div>
          </details>
          {summary && canReadProjects && (
            <nav
              className="border-t border-divider pt-3 text-sm"
              aria-label={t("workspace.dailyWork.otherWork", {
                defaultValue: "Other workspaces",
              })}
            >
              <Link
                href="/tasks?source=projects"
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {t("workBoard.projectTasks")}
              </Link>
            </nav>
          )}
        </div>
      </OperationalPageComposition>
    </section>
  )
}
