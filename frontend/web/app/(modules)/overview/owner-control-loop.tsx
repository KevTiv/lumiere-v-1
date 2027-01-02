"use client"

import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceHrefVisible } from "@lumiere/ui/lib/workspace-profile"
import { useTranslation } from "@lumiere/i18n"
import { ownerQueueHref } from "@/lib/owner-queues"
import { useRBAC } from "@/lib/rbac-context"
import type { Resource } from "@lumiere/ui/lib/rbac-types"
import Link from "next/link"
import {
  ArrowRightIcon,
  ChevronRightIcon,
  CircleAlert,
  Landmark,
  MessageSquare,
  Package,
  ReceiptText,
  Wallet,
} from "lucide-react"

import { buttonVariants } from "@lumiere/ui/components/button"
import { ExplainPopover } from "@lumiere/ui/components/contextual-help"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessTone,
} from "@lumiere/ui/components/process-tree"

interface OwnerControlLoopProps {
  overdueInvoices: number | string
  unreconciledPayments: number | string
  lowStockProducts: number | string
  pendingMessageApprovals: number | string
  draftBills?: number | string
  expenseApprovals?: number | string
  companyReady?: boolean
}

type QueueKey =
  | "overdueInvoices"
  | "unreconciledPayments"
  | "lowStockProducts"
  | "pendingMessageApprovals"
  | "draftBills"
  | "expenseApprovals"

const CONTROL_ITEMS: Array<{
  key: QueueKey
  resource: Resource
  title: string
  href: string
  action: string
  tone: ProcessTone
}> = [
  { key: "overdueInvoices", resource: "account_move", title: "Overdue customer balances", href: ownerQueueHref("overdueInvoices"), action: "Open invoices", tone: "destructive" },
  { key: "unreconciledPayments", resource: "account_move", title: "Reconciliation exceptions", href: "/accounting?tab=payment-operations", action: "Reconcile payments", tone: "category-1" },
  { key: "lowStockProducts", resource: "module:inventory", title: "Low-stock alerts", href: ownerQueueHref("lowStockProducts"), action: "Open stock", tone: "warning" },
  { key: "pendingMessageApprovals", resource: "module:messages", title: "Message approvals", href: "/messages", action: "Review messages", tone: "category-3" },
  { key: "draftBills", resource: "account_move", title: "Draft vendor bills", href: ownerQueueHref("draftBills"), action: "Review bills", tone: "category-5" },
  { key: "expenseApprovals", resource: "hr_expense_sheet", title: "Expense reports to review", href: "/expenses?tab=expense-sheets&filter=state%3ASubmitted", action: "Review reports", tone: "category-7" },
]

function queueIcon(key: QueueKey) {
  switch (key) {
    case "overdueInvoices":
      return <CircleAlert />
    case "unreconciledPayments":
      return <Landmark />
    case "lowStockProducts":
      return <Package />
    case "pendingMessageApprovals":
      return <MessageSquare />
    case "draftBills":
      return <ReceiptText />
    case "expenseApprovals":
      return <Wallet />
  }
}

export function OwnerControlLoop(props: OwnerControlLoopProps) {
  const { t } = useTranslation()
  const { checkPermission } = useRBAC()
  const workspaceProfile = useWorkspaceProfile()
  const countFor = (key: QueueKey) =>
    props.companyReady === false
      ? t("financeReview.selectCompany", { defaultValue: "Select a company" })
      : props[key]
  const priority = (item: (typeof CONTROL_ITEMS)[number]) => {
    const value = countFor(item.key)
    return typeof value === "number" ? (value > 0 ? 2 : 0) : 1
  }
  const visibleItems = CONTROL_ITEMS.filter(
    (item) =>
      props[item.key] != null &&
      isWorkspaceHrefVisible(workspaceProfile, item.href) &&
      checkPermission(item.resource, "read").allowed,
  ).sort((a, b) => priority(b) - priority(a))
  const values = visibleItems.map((item) => countFor(item.key))
  const hasIncompleteReads = values.some((value) => typeof value !== "number")
  const attentionCount = values.filter(
    (value) => typeof value === "number" && value > 0,
  ).length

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
    defaultValue:
      "Open work for the active company. Counts reflect loaded records and are independent of the dashboard date range.",
  })

  const headerStatus =
    hasIncompleteReads
      ? "unavailable"
      : attentionCount > 0
        ? "blocked"
        : "done"
  const headerStatusLabel = hasIncompleteReads
    ? t("financeReview.queueIncomplete", { defaultValue: "Some counts unavailable" })
    : attentionCount > 0
      ? t("financeReview.queueCount", {
          defaultValue: "{{count}} queues need attention",
          count: attentionCount,
        })
      : t("financeReview.allClear", { defaultValue: "All clear" })

  const activeSummary =
    activeItems.length > 0
      ? `${clearItems.length} of ${visibleItems.length} clear, still open: ${activeItems
          .map((item) =>
            t(`financeReview.queues.${item.key}.title`, { defaultValue: item.title }),
          )
          .join(", ")}`
      : undefined

  return (
    <ProcessCard testId="owner-control-loop">
      <ProcessGroup
        monogram="F"
        tone={attentionCount > 0 ? "destructive" : hasIncompleteReads ? "warning" : "success"}
        title={queueTitle}
        summary={
          activeItems.length > 0
            ? `${activeItems.length} active`
            : t("financeReview.nothingOpen", { defaultValue: "Nothing needs attention" })
        }
        status={headerStatus}
        statusLabel={headerStatusLabel}
        collapsible={activeItems.length > 0}
        defaultOpen
        actions={
          <div className="flex items-center gap-1">
            <ExplainPopover title={queueTitle} description={queueScope} />
            {checkPermission("module:reports", "read").allowed &&
            isWorkspaceHrefVisible(workspaceProfile, "/reports") ? (
              <Link
                className={buttonVariants({ size: "sm", variant: "ghost" })}
                href="/reports"
              >
                {t("financeReview.openOwnerReports", {
                  defaultValue: "Review owner reports",
                })}
                <ArrowRightIcon
                  className="size-3.5"
                  data-icon="inline-end"
                  aria-hidden="true"
                />
              </Link>
            ) : null}
          </div>
        }
      >
        {activeItems.length > 0 ? (
          <ProcessBranch
            title={t("financeReview.activeQueues", { defaultValue: "Open work queues" })}
            summary={activeSummary}
          >
            {activeItems.map((item) => {
              const count = countFor(item.key)
              const isHot = typeof count === "number" && count > 0
              const actionLabel = t(
                `financeReview.queues.${item.key}.${
                  item.key === "lowStockProducts" ? "openStock" : "action"
                }`,
                { defaultValue: item.action },
              )
              return (
                <ProcessStep
                  key={item.key}
                  testId={`finance-queue-${item.key}`}
                  icon={queueIcon(item.key)}
                  iconTone={item.tone}
                  title={t(`financeReview.queues.${item.key}.title`, {
                    defaultValue: item.title,
                  })}
                  detail={isHot ? `${count} open` : String(count)}
                  status={isHot ? "blocked" : "unavailable"}
                  statusLabel={String(count)}
                  actions={
                    <Link
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      href={item.href}
                    >
                      <span>{actionLabel}</span>
                      <ChevronRightIcon
                        className="size-3.5 shrink-0 text-muted-foreground/70"
                        aria-hidden="true"
                      />
                    </Link>
                  }
                />
              )
            })}
          </ProcessBranch>
        ) : null}
      </ProcessGroup>

      {clearItems.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-(--panel-padding) py-2.5 text-xs text-muted-foreground">
          <span className="font-medium text-success">All clear</span>
          {clearItems.map((item) => (
            <span
              key={item.key}
              className="inline-flex items-center gap-1.5"
              data-testid={`finance-queue-${item.key}`}
            >
              <span>
                {t(`financeReview.queues.${item.key}.title`, {
                  defaultValue: item.title,
                })}
              </span>
              <span aria-hidden="true" className="text-muted-foreground/50">·</span>
              <Link
                className="text-primary underline-offset-4 hover:underline"
                href={item.href}
              >
                {t(
                  `financeReview.queues.${item.key}.${
                    item.key === "lowStockProducts" ? "openStock" : "action"
                  }`,
                  { defaultValue: item.action },
                )}
              </Link>
            </span>
          ))}
        </div>
      ) : null}
    </ProcessCard>
  )
}
