"use client"

import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceHrefVisible } from "@lumiere/ui/lib/workspace-profile"
import { useTranslation } from "@lumiere/i18n"
import { ownerQueueHref } from "@/lib/owner-queues"
import { useRBAC } from "@/lib/rbac-context"
import type { Resource } from "@lumiere/ui/lib/rbac-types"
import Link from "next/link"
import { ArrowRightIcon, ChevronRightIcon } from "lucide-react"

import { Badge } from "@lumiere/ui/components/badge"
import { buttonVariants } from "@lumiere/ui/components/button"
import { Card, CardContent, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { ExplainPopover } from "@lumiere/ui/components/contextual-help"

interface OwnerControlLoopProps {
  overdueInvoices: number | string
  unreconciledPayments: number | string
  lowStockProducts: number | string
  pendingMessageApprovals: number | string
  draftBills?: number | string
  expenseApprovals?: number | string
  companyReady?: boolean
}

const CONTROL_ITEMS: Array<{
  key: "overdueInvoices" | "unreconciledPayments" | "lowStockProducts" | "pendingMessageApprovals" | "draftBills" | "expenseApprovals"
  resource: Resource
  title: string
  href: string
  action: string
}> = [
  { key: "overdueInvoices", resource: "account_move", title: "Overdue customer balances", href: ownerQueueHref("overdueInvoices"), action: "Open invoices" },
  { key: "unreconciledPayments", resource: "account_move", title: "Reconciliation exceptions", href: "/accounting?tab=payment-operations", action: "Reconcile payments" },
  { key: "lowStockProducts", resource: "module:inventory", title: "Low-stock alerts", href: ownerQueueHref("lowStockProducts"), action: "Open stock" },
  { key: "pendingMessageApprovals", resource: "module:messages", title: "Message approvals", href: "/messages", action: "Review messages" },
  { key: "draftBills", resource: "account_move", title: "Draft vendor bills", href: ownerQueueHref("draftBills"), action: "Review bills" },
  { key: "expenseApprovals", resource: "hr_expense_sheet", title: "Expense reports to review", href: "/expenses?tab=expense-sheets&filter=state%3ASubmitted", action: "Review reports" },
]

export function OwnerControlLoop(props: OwnerControlLoopProps) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const workspaceProfile = useWorkspaceProfile()
  const countFor = (key: (typeof CONTROL_ITEMS)[number]["key"]) => props.companyReady === false
    ? t("financeReview.selectCompany", { defaultValue: "Select a company" }) : props[key]
  const priority = (item: (typeof CONTROL_ITEMS)[number]) => {
    const value = countFor(item.key)
    return typeof value === "number" ? (value > 0 ? 2 : 0) : 1
  }
  const visibleItems = CONTROL_ITEMS.filter((item) => props[item.key] != null
    && isWorkspaceHrefVisible(workspaceProfile, item.href) && checkPermission(item.resource, "read").allowed)
    .sort((a, b) => priority(b) - priority(a))
  const values = visibleItems.map((item) => countFor(item.key))
  const hasIncompleteReads = values.some((value) => typeof value !== "number")
  const attentionCount = values.filter((value) => typeof value === "number" && value > 0).length

  const activeItems = visibleItems.filter((item) => {
    const value = countFor(item.key)
    return typeof value !== "number" || value > 0
  })
  const clearItems = visibleItems.filter((item) => {
    const value = countFor(item.key)
    return typeof value === "number" && value === 0
  })

  const queueTitle = t("financeReview.queueTitle", { defaultValue: "Finance work queue" })
  const queueScope = t("financeReview.queueScope", {
    defaultValue: "Open work for the active company. Counts reflect loaded records and are independent of the dashboard date range.",
  })

  return (
    <Card data-testid="owner-control-loop" className="gap-0 py-0">
      <CardHeader className="border-b border-divider py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CardTitle className="text-sm">{queueTitle}</CardTitle>
            <ExplainPopover title={queueTitle} description={queueScope} />
            {attentionCount > 0 || hasIncompleteReads ? (
              <Badge variant={attentionCount > 0 ? "destructive" : "warning"}>
                {hasIncompleteReads
                  ? t("financeReview.queueIncomplete", { defaultValue: "Some counts unavailable" })
                  : t("financeReview.queueCount", { defaultValue: "{{count}} queues need attention", count: attentionCount })}
              </Badge>
            ) : null}
          </div>
          {checkPermission("module:reports", "read").allowed && isWorkspaceHrefVisible(workspaceProfile, "/reports") ? (
            <Link className={buttonVariants({ size: "sm", variant: "ghost" })} href="/reports">
              {t("financeReview.openOwnerReports", { defaultValue: "Review owner reports" })}
              <ArrowRightIcon className="size-3.5" data-icon="inline-end" />
            </Link>
          ) : null}
        </div>
      </CardHeader>
      {activeItems.length > 0 ? (
        <CardContent className="flex flex-col divide-y divide-divider px-0">
          {activeItems.map((item) => {
            const count = countFor(item.key)
            const isHot = typeof count === "number" && count > 0
            const actionLabel = t(`financeReview.queues.${item.key}.${item.key === "lowStockProducts" ? "openStock" : "action"}`, { defaultValue: item.action })
            return (
              <div
                key={item.key}
                className="group/queue relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                data-testid={`finance-queue-${item.key}`}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <p className="text-sm font-medium leading-snug">
                    {t(`financeReview.queues.${item.key}.title`, { defaultValue: item.title })}
                  </p>
                  {isHot ? (
                    <Badge variant="destructive" className="tabular-nums">{count}</Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground">{count}</span>
                  )}
                </div>
                <Link
                  className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground transition-colors after:absolute after:inset-0 group-hover/queue:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  href={item.href}
                >
                  <span>{actionLabel}</span>
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/70 transition-transform group-hover/queue:translate-x-0.5 group-hover/queue:text-foreground" aria-hidden="true" />
                </Link>
              </div>
            )
          })}
        </CardContent>
      ) : null}
      {clearItems.length > 0 ? (
        <CardContent className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-xs text-muted-foreground ${activeItems.length > 0 ? "border-t border-divider" : ""}`}>
          <span className="font-medium text-success">All clear</span>
          {clearItems.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5" data-testid={`finance-queue-${item.key}`}>
              <span>{t(`financeReview.queues.${item.key}.title`, { defaultValue: item.title })}</span>
              <Link
                className="text-primary underline-offset-4 hover:underline"
                href={item.href}
              >
                {t(`financeReview.queues.${item.key}.${item.key === "lowStockProducts" ? "openStock" : "action"}`, { defaultValue: item.action })}
              </Link>
            </span>
          ))}
        </CardContent>
      ) : null}
    </Card>
  )
}
