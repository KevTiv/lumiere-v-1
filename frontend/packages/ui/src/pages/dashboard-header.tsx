"use client"

import type { ReactNode } from "react"
import { Fragment, createContext, useContext } from "react"
import type { HistoryBounds, HistoryDates, HistoryPeriod } from "@lumiere/erp-shared/history-period"
import Link from "next/link"
import { Button } from "../components/button"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../components/breadcrumb"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"
import { HistoryPeriodSelect } from "../components/history-period-select"
import { MoreHorizontal, RefreshCw, Download, Pencil } from "lucide-react"
import { workspaceStyles } from "../lib/workspace-styles"

export interface HeaderOverflowItem {
  label: string
  onClick: () => void
  icon?: ReactNode
  destructive?: boolean
  disabled?: boolean
  title?: string
  testId?: string
}

interface ActionItem {
  label: string
  onClick: () => void
  icon?: ReactNode
  variant?: "default" | "outline" | "destructive" | "secondary" | "ghost" | "link"
  testId?: string
}

export type TimeRangeValue = HistoryPeriod

interface BreadcrumbItemConfig {
  label: string
  href?: string
}

interface DashboardHeaderProps {
  title: string
  description?: string
  /** Let catalog copy share a row with create controls when space permits. */
  inlineDescription?: boolean
  breadcrumbs?: BreadcrumbItemConfig[]
  primaryAction?: ReactNode
  secondaryAction?: ReactNode
  onRefresh?: () => void
  onExport?: () => void
  exportDisabled?: boolean
  exportDisabledReason?: string
  actions?: ActionItem[]
  /** Secondary / administrative actions placed inside the trailing `⋯` menu (always last). */
  overflowActions?: HeaderOverflowItem[]
  /** Optional page-customization trigger placed inside the trailing `⋯` overflow menu. */
  customizePageAction?: {
    label?: string
    onClick: () => void
    disabled?: boolean
    testId?: string
  }
  /** Optional custom `DropdownMenuItem` nodes appended inside the trailing `⋯` overflow menu. */
  extraOverflowItems?: ReactNode
  timeRange?: TimeRangeValue
  onTimeRangeChange?: (value: TimeRangeValue) => void
  timeZone?: string
  historyCoverage?: HistoryBounds
  historyCoverageDates?: HistoryDates
}

/** Content the app shell shows at the end of every DashboardHeader's actions (e.g. the notifications bell). */
const HeaderTrailingContext = createContext<ReactNode>(null)
export const HeaderTrailingProvider = HeaderTrailingContext.Provider

export function DashboardHeader({
  title,
  description,
  inlineDescription = false,
  breadcrumbs,
  primaryAction,
  secondaryAction,
  onRefresh,
  onExport,
  exportDisabled,
  exportDisabledReason,
  actions,
  overflowActions,
  customizePageAction,
  extraOverflowItems,
  timeRange = "all",
  onTimeRangeChange,
  timeZone,
  historyCoverage,
  historyCoverageDates,
}: DashboardHeaderProps) {
  const trailing = useContext(HeaderTrailingContext)
  const hasPrimaryAction = primaryAction != null && primaryAction !== false
  const resolvedActions = (actions ?? []).map((action) => ({
    ...action,
    resolvedVariant: action.variant ?? "outline",
  }))
  // Keep at most one filled primary button per header: if primaryAction is provided,
  // demote any "default" action items to outline; otherwise promote only the first one.
  const firstPrimaryIdx = hasPrimaryAction ? -1 : resolvedActions.findIndex((a) => a.resolvedVariant === "default")
  const secondaryActionItems = resolvedActions
    .map((action, idx) =>
      action.resolvedVariant === "default" && idx !== firstPrimaryIdx
        ? { ...action, resolvedVariant: "outline" as const }
        : action,
    )
    .filter((_, idx) => idx !== firstPrimaryIdx)
  const primaryActionItems = firstPrimaryIdx >= 0 ? [resolvedActions[firstPrimaryIdx]!] : []

  const builtOverflow: HeaderOverflowItem[] = [
    ...(overflowActions ?? []),
    ...(customizePageAction ? [{
      label: customizePageAction.label ?? "Customize page",
      onClick: customizePageAction.onClick,
      disabled: customizePageAction.disabled,
      icon: <Pencil className="size-3.5 text-muted-foreground" aria-hidden="true" />,
      testId: customizePageAction.testId ?? "header-overflow-customize-page",
    }] : []),
    ...(onRefresh ? [{
      label: "Refresh",
      onClick: onRefresh,
      icon: <RefreshCw className="size-3.5 text-muted-foreground" aria-hidden="true" />,
      testId: "header-overflow-refresh",
    }] : []),
    ...(onExport ? [{
      label: "Export",
      onClick: onExport,
      disabled: exportDisabled,
      title: exportDisabledReason,
      icon: <Download className="size-3.5 text-muted-foreground" aria-hidden="true" />,
      testId: "header-overflow-export",
    }] : []),
  ]
  const hasExtraOverflow = extraOverflowItems != null && extraOverflowItems !== false
  const hasOverflowMenu = builtOverflow.length > 0 || hasExtraOverflow

  const primaryLayout = hasPrimaryAction && (!description || inlineDescription) && !breadcrumbs?.length && !actions?.length &&
    !onTimeRangeChange && !onRefresh && !onExport && !trailing

  return (
    <header className={`${workspaceStyles.pageHeader} @container/page-header`} data-ui="page-header" data-layout={primaryLayout ? "primary" : undefined}>
      {breadcrumbs && breadcrumbs.length > 0 ? (
        <Breadcrumb className="col-span-full" data-slot="record-breadcrumbs">
          <BreadcrumbList>
            {breadcrumbs.map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 1
              return (
                <Fragment key={`${crumb.label}-${index}`}>
                  <BreadcrumbItem>
                    {isLast || !crumb.href ? (
                      <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink render={<Link href={crumb.href} />}>
                        {crumb.label}
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                  {!isLast ? <BreadcrumbSeparator /> : null}
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}
      <div className="min-w-0 space-y-1" data-ui="page-header-copy">
        <h1 className={workspaceStyles.pageTitle} data-ui="page-title">{title}</h1>
        {description && (
          <p className={workspaceStyles.pageDescription} title={description}>{description}</p>
        )}
      </div>
      <div className={workspaceStyles.actions} data-ui="page-header-actions">
        {onTimeRangeChange ? (
          <HistoryPeriodSelect
            value={timeRange}
            onChange={onTimeRangeChange}
            timeZone={timeZone}
            coverage={historyCoverage}
            coverageDates={historyCoverageDates}
            enableShortcuts
          />
        ) : null}
        {secondaryActionItems.map((action) => (
          <Button
            key={action.label}
            size="sm"
            variant={action.resolvedVariant}
            onClick={action.onClick}
            title={action.icon ? action.label : undefined}
            data-testid={action.testId}
          >
            {action.icon}
            {action.icon ? (
              <span data-slot="header-action-label">{action.label}</span>
            ) : (
              action.label
            )}
          </Button>
        ))}
        {hasPrimaryAction || primaryActionItems.length > 0 ? (
          <div className="contents" data-slot="header-primary-action">
            {primaryAction}
            {primaryActionItems.map((action) => (
              <Button
                key={action.label}
                size="sm"
                variant="default"
                onClick={action.onClick}
                data-testid={action.testId}
              >
                {action.icon}
                {action.label}
              </Button>
            ))}
          </div>
        ) : null}
        {secondaryAction}
        {hasOverflowMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="More actions"
                data-testid="page-header-overflow"
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {builtOverflow.map((item, idx) => (
                <Fragment key={item.label}>
                  {item.destructive && idx > 0 ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem
                    disabled={item.disabled}
                    title={item.title}
                    onClick={item.onClick}
                    data-testid={item.testId}
                    className={item.destructive ? "text-destructive focus:text-destructive" : undefined}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </DropdownMenuItem>
                </Fragment>
              ))}
              {hasExtraOverflow && builtOverflow.length > 0 ? <DropdownMenuSeparator /> : null}
              {hasExtraOverflow ? extraOverflowItems : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {trailing}
      </div>
    </header>
  )
}
