"use client"
import { i18n, useTranslation } from "@lumiere/i18n"
import Link from "next/link"
import { Fragment, type ReactNode } from "react"
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "../lib/utils"
import { Button } from "../components/button"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../components/breadcrumb"
import { Tabs, TabsContent } from "../components/tabs"
import { ContextTabsList, ContextTabsTrigger } from "../components/context-tabs"
import { workspaceStyles } from "../lib/workspace-styles"

export interface RecordPageCrumb {
  label: string
  /** Omit on the last crumb: it is the page itself. */
  href?: string
}

export interface RecordPageNavigation {
  /** 1-based place of this record in the list it was opened from. */
  position: number
  total: number
  previous?: { href: string; label: string }
  next?: { href: string; label: string }
}

export interface RecordPagePager {
  /** 1-based position of the current record. */
  current: number
  total: number
  onPrev?: () => void
  onNext?: () => void
  label?: string
}

export interface RecordPageTab {
  id: string
  /** Place the rail below this tab when its content needs the full workspace. */
  fullWidth?: boolean
  label: string
  content: ReactNode
}

export interface RecordPageProps {
  breadcrumbs: ReadonlyArray<RecordPageCrumb>
  title: ReactNode
  subtitle?: ReactNode
  /** Next to the title, e.g. a state badge. */
  badge?: ReactNode
  /** Where the record is in its flow, e.g. a `StatusBar`. */
  statusBar?: ReactNode
  /** The record's actions, shown in the header. */
  actions?: ReactNode
  /** Related-record buttons, e.g. a `SmartButtons` row, shown under the title. */
  smartButtons?: ReactNode
  /** Task guidance that remains visible when switching record views. */
  guidance?: ReactNode
  /** Optional 1/3 right rail (details, AI suggestions, related links) alongside the 2/3 tabbed work area. */
  rail?: ReactNode
  navigation?: RecordPageNavigation
  pager?: RecordPagePager
  tabs: ReadonlyArray<RecordPageTab>
  activeTab: string
  onTabChange: (tabId: string) => void
  /** Prefix for test ids, e.g. `sale-order` gives `sale-order-page`, `sale-order-tab-lines`. */
  testIdPrefix: string
  className?: string
}

/**
 * Full-page view of one record: where it sits (breadcrumbs, previous/next), what it is (title,
 * state), what can be done with it (actions), and its content in tabs. The page owns no data;
 * callers pass in rendered pieces.
 */
export function RecordPage({
  breadcrumbs,
  title,
  subtitle,
  badge,
  statusBar,
  actions,
  smartButtons,
  guidance,
  rail,
  navigation,
  pager,
  tabs,
  activeTab,
  onTabChange,
  testIdPrefix,
  className,
}: RecordPageProps) {
  const { t } = useTranslation()
  const fullWidth = tabs.find((tab) => tab.id === activeTab)?.fullWidth
  return (
    <div className={cn("min-w-0 space-y-(--group-gap)", className)} data-testid={`${testIdPrefix}-page`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Breadcrumb className="min-w-0 max-w-full [overflow-wrap:anywhere]" aria-label={t("workspaceShell.breadcrumb", { defaultValue: "Breadcrumb" })} data-slot="record-breadcrumbs">
          <BreadcrumbList>
            {breadcrumbs.map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 1
              return (
                <Fragment key={`${crumb.label}-${index}`}>
                  <BreadcrumbItem>
                    {isLast ? (
                      <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                    ) : crumb.href ? (
                      <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>
                    ) : (
                      <span>{crumb.label}</span>
                    )}
                  </BreadcrumbItem>
                  {isLast ? null : <BreadcrumbSeparator />}
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>

        {navigation && navigation.total > 1 ? (
          <div className="flex items-center gap-1" data-testid={`${testIdPrefix}-navigation`}>
            <span className="mr-1 text-xs tabular-nums text-muted-foreground">
              {navigation.position} / {navigation.total}
            </span>
            <NavButton direction="previous" target={navigation.previous} testIdPrefix={testIdPrefix} />
            <NavButton direction="next" target={navigation.next} testIdPrefix={testIdPrefix} />
          </div>
        ) : pager && pager.total > 0 ? (
          <nav
            aria-label={pager.label ?? t("workspaceShell.recordPager", { defaultValue: "Record pagination" })}
            className="inline-flex items-center gap-1"
            data-testid={`${testIdPrefix}-pager`}
          >
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="h-7 w-7"
              onClick={pager.onPrev}
              disabled={!pager.onPrev || pager.current <= 1}
              aria-label={t("workspaceShell.previousRecord", { defaultValue: "Previous record" })}
              data-testid={`${testIdPrefix}-pager-prev`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <span
              className="px-1.5 text-xs tabular-nums text-muted-foreground"
              data-testid={`${testIdPrefix}-pager-status`}
            >
              {pager.current} of {pager.total}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="h-7 w-7"
              onClick={pager.onNext}
              disabled={!pager.onNext || pager.current >= pager.total}
              aria-label={t("workspaceShell.nextRecord", { defaultValue: "Next record" })}
              data-testid={`${testIdPrefix}-pager-next`}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </nav>
        ) : null}
      </div>

      <header className="space-y-(--section-gap)">
        <div className={workspaceStyles.pageHeader} data-ui="page-header">
          <div className="min-w-0 space-y-1" data-ui="page-header-copy">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className={workspaceStyles.pageTitle} data-ui="page-title" data-testid={`${testIdPrefix}-title`}>
                {title}
              </h1>
              {badge}
            </div>
            {subtitle ? <p className={workspaceStyles.pageDescription}>{subtitle}</p> : null}
          </div>
          {actions ? (
            <div className={workspaceStyles.actions} data-ui="page-header-actions" data-testid={`${testIdPrefix}-actions`}>
              {actions}
            </div>
          ) : null}
        </div>
        {smartButtons}
        {statusBar}
      </header>

      {guidance}

      <div
        className={cn(
          "min-w-0",
          rail && "grid grid-cols-1 items-start gap-(--section-gap)",
          rail && !fullWidth && "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]",
        )}
      >
        <Tabs value={activeTab} onValueChange={(tabId) => onTabChange(String(tabId))} className="flex min-w-0 flex-col gap-(--section-gap)">
          <div className="-mx-1 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
            <ContextTabsList aria-label={i18n.t("ui.entityViews.recordPage.recordViews")}>
              {tabs.map((tab) => (
                <ContextTabsTrigger
                  key={tab.id}
                  value={tab.id}
                  data-testid={`${testIdPrefix}-tab-${tab.id}`}
                >
                  {tab.label}
                </ContextTabsTrigger>
              ))}
            </ContextTabsList>
          </div>
          {tabs.map((tab) => (
            <TabsContent key={tab.id} value={tab.id} className="min-w-0">
              {tab.content}
            </TabsContent>
          ))}
        </Tabs>
        {rail ? <aside className="min-w-0 space-y-(--section-gap)">{rail}</aside> : null}
      </div>
    </div>
  )
}

export interface RecordNextStepCardProps {
  title: string
  description: string
  actionLabel: string
  onAction: () => void
  disabled?: boolean
  variant?: "default" | "outline"
  testId?: string
  className?: string
}

/**
 * Factual, state-driven next-step callout placed at the top of a record page's right rail.
 * Render only when a real, permitted next workflow step exists on the page.
 */
export function RecordNextStepCard({
  title,
  description,
  actionLabel,
  onAction,
  disabled,
  variant = "default",
  testId,
  className,
}: RecordNextStepCardProps) {
  return (
    <section
      aria-label={title}
      data-testid={testId}
      className={cn(
        "rounded-lg border border-primary/25 bg-primary/[0.04] p-4 space-y-3",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-1">
          <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
            {title}
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        variant={variant}
        disabled={disabled}
        onClick={onAction}
        className="w-full justify-between"
        data-testid={testId ? `${testId}-action` : undefined}
      >
        <span>{actionLabel}</span>
        <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      </Button>
    </section>
  )
}

function NavButton({
  direction,
  target,
  testIdPrefix,
}: {
  direction: "previous" | "next"
  target: { href: string; label: string } | undefined
  testIdPrefix: string
}) {
  useTranslation()
  const Icon = direction === "previous" ? ChevronLeft : ChevronRight
  const label = direction === "previous" ? i18n.t("ui.entityViews.recordPage.previousRecord") : i18n.t("ui.entityViews.recordPage.nextRecord")
  if (!target) {
    return (
      <Button variant="ghost" size="icon" disabled aria-label={label} data-testid={`${testIdPrefix}-${direction}`}>
        <Icon className="h-4 w-4" />
      </Button>
    )
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`${label}: ${target.label}`}
      title={target.label}
      data-testid={`${testIdPrefix}-${direction}`}
      nativeButton={false}
      render={<Link href={target.href} />}
    >
      <Icon className="h-4 w-4" />
    </Button>
  )
}
