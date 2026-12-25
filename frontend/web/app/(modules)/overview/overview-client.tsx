"use client"

import { useMemo, useState, useRef, useCallback, useEffect } from "react"
import { useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible } from "@lumiere/ui/lib/workspace-profile"
import Link from "next/link"
import { useHistoryPeriod } from "@/lib/use-history-period"
import { useRouter } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import {
  Button,
  DashboardGrid,
  DashboardHeader,
  MissingOrganization,
  exportDashboardToPng,
  isTimestampInRange,
  percentChange,
  previousPeriodMs,
  timeRangeToMs,
} from "@lumiere/ui"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@lumiere/ui/components/dropdown-menu"
import { ChevronDown, FileSpreadsheet, Plus, Receipt, ShoppingCart, UserPlus } from "lucide-react"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { ModulePageComposition, usePageCompositionActionSlot } from "@lumiere/ui/pages/page-composition-host"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { toDashboardSections, overviewDashboardWebOptions } from "@lumiere/ui/lib/presentation-dashboard"
import { overviewDashboardDefinition, type DashboardDefinition, type OverviewDashboardData } from "@lumiere/presentation-core"
import { useOverviewModuleSubscription } from "@/lib/module-subscription-hooks"
import { enumTag } from "@/lib/accounting-post-draft"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useSaleOrders, type SaleOrder } from "@lumiere/query-hooks/hooks/sales"
import { useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { usePaymentReconciliations, usePaymentTransactions } from "@lumiere/query-hooks/hooks/accounting"
import { useStockQuants, useReplenishmentRules } from "@lumiere/query-hooks/hooks/inventory"
import { usePurchaseOrders, type PurchaseOrder } from "@lumiere/query-hooks/hooks/purchasing"
import { useTasks, useProjects, type ProjectTask, type ProjectProject } from "@lumiere/query-hooks/hooks/projects"
import { useContacts, type Contact } from "@lumiere/query-hooks/hooks/crm"
import { useAiActionDraftInboxCount } from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { resolveHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { useExpenseSheetsToApprove } from "@lumiere/query-hooks/hooks/expenses"
import { useMessageBatches } from "@lumiere/query-hooks/hooks/messages"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { stockReorderQueue } from "@lumiere/erp-shared/replenishment-stock"
import { isDraftVendorBill, overduePostedInvoices } from "@/lib/owner-queues"
import { OwnerControlLoop } from "./owner-control-loop"
import { ActivationChecklistPanel } from "./activation-checklist-panel"
import { useProductivitySections } from "@/lib/use-productivity-sections"
import { DailyWorkWorkspace } from "../../../components/daily-work-workspace"
import { overviewResourceStatus, resourceStatusLabel, combinedResourceStatus, type OverviewInitialStates } from "./resource-state"
import {
  confirmedOrder,
  confirmedOrderTrend,
  orderDate,
  overviewExportGate,
  overviewFinancialInputsComplete,
  overviewMoneySummary,
} from "./financial-summary"
import { overviewTaskMetrics } from "./task-metrics"

interface OverviewClientProps {
  organizationId?: number
  initialResourceStates?: OverviewInitialStates
  initialOrders?: SaleOrder[]
  initialTasks?: ProjectTask[]
  initialProjects?: ProjectProject[]
  initialPurchaseOrders?: PurchaseOrder[]
  initialContacts?: Contact[]
}

const RESOURCE_LABELS: Record<string, string> = {
  "sale-orders": "Sales orders",
  "account-moves": "Invoices & bills",
  "stock-quants": "Stock on hand",
  "replenishment-rules": "Replenishment rules",
  tasks: "Tasks",
  projects: "Projects",
  "purchase-orders": "Purchase orders",
  contacts: "Contacts",
  "payment-transactions": "Payment transactions",
  "payment-reconciliations": "Payment reconciliations",
  "message-batches": "Message batches",
  "ai-action-drafts": "AI action drafts",
  "expense-sheets-to-approve": "Expense approvals",
  currencies: "Currencies",
}

function formatResourceLabel(resource: string): string {
  const mapped = RESOURCE_LABELS[resource]
  if (mapped) return mapped
  const words = resource.replaceAll("-", " ").trim()
  return words ? words[0]!.toUpperCase() + words.slice(1) : resource
}

function matchesCompany(row: Record<string, unknown>, companyId: number | null): boolean {
  if (companyId == null || companyId <= 0) return false
  return String(row.companyId ?? row.company_id ?? "") === String(companyId)
}

function isOpenSaleOrder(row: Record<string, unknown>): boolean {
  const state = enumTag(row.state).toLowerCase()
  return state !== "" && !["done", "cancel", "cancelled"].includes(state)
}

function orderTimestampMs(row: Record<string, unknown>): number {
  return orderDate(row)?.getTime() ?? NaN
}

function OverviewDashboardSkeleton() {
  return (
    <div className="space-y-10" data-testid="overview-dashboard-skeleton">
      <section className="space-y-4">
        <Skeleton className="h-4 w-28" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-24 rounded-xl" />
          ))}
        </div>
      </section>
      <section className="space-y-4">
        <Skeleton className="h-[340px] w-full rounded-xl" />
      </section>
      <section className="space-y-4">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-48 w-full rounded-xl" />
      </section>
    </div>
  )
}

export function OverviewClient(props: OverviewClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <OverviewClientLoaded {...props} organizationId={props.organizationId} />
}

function OverviewClientLoaded({
  organizationId,
  initialResourceStates,
  initialOrders,
  initialTasks,
  initialProjects,
  initialPurchaseOrders,
  initialContacts,
}: OverviewClientProps & { organizationId: number }) {
  useOverviewModuleSubscription()
  const { t, i18n } = useTranslation()
  const [timeRange, setTimeRange, invalidPeriod] = useHistoryPeriod()
  const { target: compositionTarget, slot: compositionSlot } = usePageCompositionActionSlot()
  const historyBounds = useMemo(() => invalidPeriod ? null : resolveHistoryPeriod(timeRange, { timeZone: "UTC" }), [invalidPeriod, timeRange])
  const { orgId } = orgBigInts(organizationId)
  const { activeCompanyReady, identity } = useErpSession()
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const companies = useCompanies(organizationId, true)
  const companyName = companies.data?.find((company) => String(company.id) === String(operatingCompanyId))?.name

  const ordersQuery = useSaleOrders(orgId, initialOrders)
  const movesQuery = useAccountMoves(orgId)
  const stockCompanyId = activeCompanyReady && operatingCompanyId ? BigInt(operatingCompanyId) : undefined
  const stockQuantsQuery = useStockQuants(orgId, undefined, stockCompanyId != null, stockCompanyId)
  const reorderRulesQuery = useReplenishmentRules(orgId, undefined, stockCompanyId != null, stockCompanyId)
  const tasksQuery = useTasks(orgId, initialTasks)
  const projectsQuery = useProjects(orgId, initialProjects)
  const purchaseOrdersQuery = usePurchaseOrders(orgId, initialPurchaseOrders)
  const contactsQuery = useContacts(orgId, initialContacts)
  const paymentTransactionsQuery = usePaymentTransactions(orgId)
  const paymentReconciliationsQuery = usePaymentReconciliations(orgId)
  const messageBatchesQuery = useMessageBatches(orgId)
  const currenciesQuery = useCurrencies()
  const currencyCodes = useMemo(() => currencyCodeMap(currenciesQuery.data ?? []), [currenciesQuery.data])
  const expenseApprovalsQuery = useExpenseSheetsToApprove(orgId)
  const aiDraftsQuery = useAiActionDraftInboxCount(
    organizationId,
    activeCompanyReady && Boolean(identity) && operatingCompanyId != null && operatingCompanyId > 0,
    identity ?? undefined,
    operatingCompanyId ?? undefined,
  )
  // Arrays are calculation inputs only; canonical statuses gate every displayed value.
  const orders = ordersQuery.data ?? []
  const moves = movesQuery.data ?? []
  const stockQuants = stockQuantsQuery.data ?? []
  const reorderRules = reorderRulesQuery.data ?? []
  const tasks = tasksQuery.data ?? []
  const contacts = contactsQuery.data ?? []
  const paymentTransactions = paymentTransactionsQuery.data ?? []
  const paymentReconciliations = paymentReconciliationsQuery.data ?? []
  const messageBatches = messageBatchesQuery.data ?? []
  const pendingAiDrafts = aiDraftsQuery.count
  const resourceStates = {
    "sale-orders": overviewResourceStatus(ordersQuery, initialResourceStates?.["sale-orders"]),
    "account-moves": overviewResourceStatus(movesQuery),
    "stock-quants": overviewResourceStatus(stockQuantsQuery),
    "replenishment-rules": overviewResourceStatus(reorderRulesQuery),
    tasks: overviewResourceStatus(tasksQuery, initialResourceStates?.tasks),
    projects: overviewResourceStatus(projectsQuery, initialResourceStates?.projects),
    "purchase-orders": overviewResourceStatus(purchaseOrdersQuery, initialResourceStates?.["purchase-orders"]),
    contacts: overviewResourceStatus(contactsQuery, initialResourceStates?.contacts),
    "payment-transactions": overviewResourceStatus(paymentTransactionsQuery),
    "payment-reconciliations": overviewResourceStatus(paymentReconciliationsQuery),
    "message-batches": overviewResourceStatus(messageBatchesQuery),
    "ai-action-drafts": overviewResourceStatus(aiDraftsQuery),
    "expense-sheets-to-approve": overviewResourceStatus(expenseApprovalsQuery),
    currencies: overviewResourceStatus(currenciesQuery),
  }
  const companyState = operatingCompanyId != null && operatingCompanyId > 0 ? undefined
    : t("overview.financial.selectCompany", { defaultValue: "Select an operating company" })
  const salesState = invalidPeriod ? t("common.historyPeriod.invalidLink", { defaultValue: "This link has an invalid date range. Choose a valid period to inspect records." }) : companyState ?? resourceStatusLabel(resourceStates["sale-orders"])
  const tasksState = companyState ?? resourceStatusLabel(resourceStates.tasks)
  const contactsState = companyState ?? resourceStatusLabel(resourceStates.contacts)
  const movesState = companyState ?? resourceStatusLabel(resourceStates["account-moves"])
  const currencyState = resourceStatusLabel(resourceStates.currencies)
  const aiState = resourceStatusLabel(resourceStates["ai-action-drafts"])
  const paymentsState = companyState ?? resourceStatusLabel(combinedResourceStatus(resourceStates["payment-transactions"], resourceStates["payment-reconciliations"]))
  const stockState = companyState ?? resourceStatusLabel(combinedResourceStatus(resourceStates["stock-quants"], resourceStates["replenishment-rules"]))
  const messagesState = companyState ?? resourceStatusLabel(resourceStates["message-batches"])
  const [isHydrated, setIsHydrated] = useState(false)

  useEffect(() => {
    setIsHydrated(true)
  }, [])

  const { startMs, endMs } = useMemo(() => timeRangeToMs(timeRange), [timeRange])
  const previousRange = useMemo(() => previousPeriodMs(timeRange), [timeRange])

  const scopedOrders = useMemo(
    () => orders.filter((row) => matchesCompany(row as Record<string, unknown>, operatingCompanyId)),
    [orders, operatingCompanyId],
  )
  const scopedMoves = useMemo(
    () => moves.filter((row) => row.organizationId === orgId && matchesCompany(row as Record<string, unknown>, operatingCompanyId)),
    [moves, operatingCompanyId, orgId],
  )
  const scopedTasks = useMemo(
    () => tasks.filter((row) => matchesCompany(row as Record<string, unknown>, operatingCompanyId)),
    [tasks, operatingCompanyId],
  )
  const scopedContacts = useMemo(
    () => contacts.filter((row) => matchesCompany(row as Record<string, unknown>, operatingCompanyId)),
    [contacts, operatingCompanyId],
  )
  const ordersComplete = overviewFinancialInputsComplete(scopedOrders, "orders")
  const invoicesComplete = overviewFinancialInputsComplete(scopedMoves, "invoices")
  const incompleteFinancialData = t("overview.financial.incompleteSource", { defaultValue: "Required financial fields unavailable" })

  const periodMetrics = useMemo(() => {
    const currentOrders = scopedOrders
      .filter((order) => {
        if (!confirmedOrder(order)) return false
        const ms = orderTimestampMs(order as Record<string, unknown>)
        return isTimestampInRange(ms, startMs, endMs)
      })

    const currentOpenOrders = scopedOrders.filter((order) => {
      if (!isOpenSaleOrder(order as Record<string, unknown>)) return false
      const ms = orderTimestampMs(order as Record<string, unknown>)
      return isTimestampInRange(ms, startMs, endMs)
    }).length

    const previousOpenOrders = scopedOrders.filter((order) => {
      if (!isOpenSaleOrder(order as Record<string, unknown>)) return false
      const ms = orderTimestampMs(order as Record<string, unknown>)
      return previousRange != null && isTimestampInRange(ms, previousRange.startMs, previousRange.endMs)
    }).length

    return {
      currentOrders,
      currentOpenOrders,
      openOrdersChange: previousRange ? percentChange(currentOpenOrders, previousOpenOrders) : undefined,
    }
  }, [scopedOrders, startMs, endMs, previousRange])

  const salesTrendValues = useMemo(() => confirmedOrderTrend(scopedOrders, new Date(), i18n.language, timeRange), [scopedOrders, i18n.language, timeRange])

  const overdueInvoices = useMemo(() => overduePostedInvoices(scopedMoves), [scopedMoves])
  const orderTotal = useMemo(
    () => overviewMoneySummary(periodMetrics.currentOrders, currencyCodes, "amountTotal", i18n.language),
    [periodMetrics.currentOrders, currencyCodes, i18n.language],
  )
  const overdueTotal = useMemo(
    () => overviewMoneySummary(overdueInvoices, currencyCodes, "amountResidual", i18n.language),
    [overdueInvoices, currencyCodes, i18n.language],
  )
  const taskMetrics = useMemo(
    () => overviewTaskMetrics(scopedTasks, resourceStates.tasks),
    [scopedTasks, resourceStates.tasks],
  )
  const lowStock = useMemo(
    () => stockReorderQueue(stockQuants, reorderRules, { organizationId: orgId, companyId: operatingCompanyId }),
    [stockQuants, reorderRules, orgId, operatingCompanyId],
  )
  const expenseApprovalsScopeIncomplete = useMemo(
    () => (expenseApprovalsQuery.data ?? []).some((row) => !(Number(row.companyId ?? row.company_id) > 0)),
    [expenseApprovalsQuery.data],
  )
  const exportGate = useMemo(
    () => overviewExportGate({
      invalidPeriod,
      companyReady: operatingCompanyId != null && operatingCompanyId > 0,
      resourceStates,
      ordersComplete,
      invoicesComplete,
      orderTotalAvailable: orderTotal != null,
      overdueTotalAvailable: overdueTotal != null,
      tasksComplete: taskMetrics.openCount != null && taskMetrics.overdueCount != null,
      lowStockIncomplete: lowStock.incomplete > 0,
      expenseApprovalsScopeIncomplete,
    }),
    [
      invalidPeriod,
      operatingCompanyId,
      resourceStates,
      ordersComplete,
      invoicesComplete,
      orderTotal,
      overdueTotal,
      taskMetrics.openCount,
      taskMetrics.overdueCount,
      lowStock.incomplete,
      expenseApprovalsScopeIncomplete,
    ],
  )

  const liveSections = useMemo(() => {
    const incompleteTaskData = t("overview.financial.incompleteTasks", { defaultValue: "Required task fields unavailable" })
    const { currentOpenOrders, openOrdersChange } = periodMetrics
    const unavailableMoney = t("overview.financial.incompleteMoney", { defaultValue: "Amount or currency unavailable" })

    const needsAttentionRows = [
      {
        reference: `${t("overview.dashboard.overdue")} Invoices`,
        amount: movesState ?? (!invoicesComplete ? incompleteFinancialData : String(overdueInvoices.length)),
        status: movesState ?? currencyState ?? (!invoicesComplete ? incompleteFinancialData : overdueTotal == null ? unavailableMoney : overdueTotal || t("overview.financial.noOverdueBalance", { defaultValue: "No known overdue balance" })),
      },
      {
        reference: t("overview.dashboard.stats.pendingAiDrafts"),
        amount: aiState ?? String(pendingAiDrafts),
        status: t("overview.dashboard.actions.aiDrafts"),
      },
      {
        reference: t("projects.dashboard.overdueTasks"),
        amount: tasksState ?? (taskMetrics.overdueCount == null ? incompleteTaskData : String(taskMetrics.overdueCount)),
        status: t("overview.dashboard.actions.projects"),
      },
    ]

    const data: OverviewDashboardData = {
      metrics: {
        revenue: {
          value: salesState ?? currencyState ?? (!ordersComplete ? incompleteFinancialData : orderTotal == null ? unavailableMoney : orderTotal || t("overview.financial.noConfirmedOrders", { defaultValue: "No confirmed orders" })),
        },
        "open-sales-orders": { value: salesState ?? (!ordersComplete ? incompleteFinancialData : String(currentOpenOrders)), change: salesState || !ordersComplete ? undefined : openOrdersChange },
        "open-tasks": { value: tasksState ?? (taskMetrics.openCount == null ? incompleteTaskData : String(taskMetrics.openCount)) },
        contacts: { value: contactsState ?? String(scopedContacts.length) },
      },
      series: {
        revenue: salesTrendValues,
      },
      tables: { "needs-attention": needsAttentionRows },
    }
    // The shared presentation binding is retained; visible labels describe order values/counts.
    const definition: DashboardDefinition = { ...overviewDashboardDefinition,
      sections: overviewDashboardDefinition.sections
        .filter((section) => !(salesState || !ordersComplete) || section.id !== "overview-revenue")
        .map((section) => section.id === "overview-revenue" ? { ...section, widgets: [{ ...section.widgets[0],
          series: [{ id: t("overview.financial.orders", { defaultValue: "Confirmed orders" }), binding: "revenue" }],
        }] } : section),
    }
    return toDashboardSections(definition, data, (key) => key === "sales.dashboard.widgets.revenue"
      ? t("overview.financial.confirmedOrderValue", { defaultValue: "Confirmed order value · by currency" })
      : key === "overview.dashboard.widgets.salesTrend"
        ? t("overview.financial.selectedOrderTrend", { defaultValue: "Confirmed orders · selected period" }) : t(key), overviewDashboardWebOptions)
  }, [overdueInvoices, orderTotal, overdueTotal, taskMetrics, scopedContacts, pendingAiDrafts, salesTrendValues, periodMetrics, salesState, tasksState, contactsState, movesState, aiState, currencyState, ordersComplete, invoicesComplete, incompleteFinancialData, t])

  const ownerControlLoop = useMemo(() => {
    const reconciledTransactionIds = new Set(paymentReconciliations.map((row) => String((row as Record<string, unknown>).paymentTransactionId ?? "")))
    const unreconciledPayments = paymentTransactions.filter((row) => {
      const payment = row as Record<string, unknown>
      return matchesCompany(payment, operatingCompanyId) && enumTag(payment.status) === "Posted" && !reconciledTransactionIds.has(String(payment.id))
    }).length
    const lowStockProducts = lowStock.incomplete ? t("inventory.stockReadIncomplete", { defaultValue: "Stock data incomplete" }) : lowStock.entries.length
    const pendingMessageApprovals = messageBatches.filter((row) => matchesCompany(row as Record<string, unknown>, operatingCompanyId) && enumTag((row as Record<string, unknown>).status) === "PendingApproval").length
    const overdueInvoiceCount = invoicesComplete ? overdueInvoices.length : incompleteFinancialData
    const draftBills = scopedMoves.filter(isDraftVendorBill).length
    return { overdueInvoices: overdueInvoiceCount, unreconciledPayments, lowStockProducts, pendingMessageApprovals, draftBills }
  }, [messageBatches, operatingCompanyId, paymentReconciliations, paymentTransactions, lowStock, overdueInvoices.length, scopedMoves, invoicesComplete, incompleteFinancialData, t])

  const router = useRouter()
  const workspaceProfile = useWorkspaceProfile()
  const myWorkActions = useMemo(
    () => [
      ...(workspaceProfile !== "finance-alpha" ? [{ id: "new-task", label: t("workspace.actions.openMyWork", { defaultValue: "Open my work" }), icon: "plus", color: "blue" as const, onClick: () => router.push("/tasks") }] : []),
      { id: "upload", label: t("workspace.actions.upload"), icon: "upload", color: "green" as const, onClick: () => router.push("/documents?tab=documents") },
      ...(isWorkspaceSurfaceVisible(workspaceProfile, "projects") ? [{ id: "log-time", label: t("workspace.actions.logTime"), icon: "refresh", color: "orange" as const, onClick: () => router.push("/projects?tab=timesheets") }] : []),
      { id: "new-event", label: t("workspace.actions.newEvent"), icon: "calendar", color: "purple" as const, onClick: () => router.push("/calendar?tab=calendar&create=event") },
    ],
    [t, router, workspaceProfile],
  )
  const myWorkSections = useProductivitySections({
    organizationId: orgId,
    tasks,
    projects: projectsQuery.data ?? [],
    quickActions: myWorkActions,
    idPrefix: "overview-work",
    workspaceProfile,
  })
  const dashboardGridRef = useRef<HTMLDivElement>(null)
  const handleDashboardExport = useCallback(async () => {
    if (!dashboardGridRef.current || !exportGate.allowed) return
    await exportDashboardToPng(dashboardGridRef.current, "overview-dashboard")
  }, [exportGate.allowed])

  const keyMetrics = liveSections.filter((section) => section.id === "overview-kpis")
  const analysisSections = liveSections.filter((section) => section.id !== "overview-kpis")
  const workSections = myWorkSections.map((section) => section.id === "overview-work-quick-actions" ? { ...section, title: undefined } : section)
  const ownerContent = (
    <OwnerControlLoop
      companyReady={operatingCompanyId != null && operatingCompanyId > 0}
      draftBills={movesState ?? ownerControlLoop.draftBills}
      expenseApprovals={resourceStatusLabel(resourceStates["expense-sheets-to-approve"])
        ?? (expenseApprovalsScopeIncomplete
          ? "Scope unavailable"
          : (expenseApprovalsQuery.data ?? []).filter((row) => matchesCompany(row, operatingCompanyId)).length)}
      overdueInvoices={movesState ?? ownerControlLoop.overdueInvoices}
      unreconciledPayments={paymentsState ?? ownerControlLoop.unreconciledPayments}
      lowStockProducts={stockState ?? ownerControlLoop.lowStockProducts}
      pendingMessageApprovals={messagesState ?? ownerControlLoop.pendingMessageApprovals}
    />
  )
  const activationContent = <ActivationChecklistPanel organizationId={organizationId} companyId={operatingCompanyId} collapseWhenReady />
  const dailyWorkContent = workspaceProfile === "finance-alpha" ? <DailyWorkWorkspace organizationId={organizationId} summary /> : null
  const compositionSections = [
    createPageContentSection({ id: "overview-owner-control-loop", title: t("financeReview.queueTitle", { defaultValue: "Finance work queue" }), content: ownerContent }),
    ...keyMetrics,
    ...analysisSections,
    ...(dailyWorkContent ? [createPageContentSection({ id: "overview-daily-work", title: t("workspace.actions.openMyWork", { defaultValue: "My work" }), content: dailyWorkContent })] : []),
    ...workSections,
    createPageContentSection({ id: "overview-activation", title: t("activation.title", { defaultValue: "Getting started" }), content: activationContent }),
  ]

  const createMenuItems = useMemo(
    () => [
      ...(isWorkspaceSurfaceVisible(workspaceProfile, "purchasing")
        ? [{ id: "purchase-order", label: t("overview.createMenu.purchaseOrder", { defaultValue: "Purchase order" }), href: "/purchasing?tab=orders&create=1", icon: ShoppingCart }]
        : []),
      ...(isWorkspaceSurfaceVisible(workspaceProfile, "sales")
        ? [{ id: "sales-quotation", label: t("overview.createMenu.salesQuotation", { defaultValue: "Sales quotation" }), href: "/sales?tab=orders&create=1", icon: FileSpreadsheet }]
        : []),
      ...(isWorkspaceSurfaceVisible(workspaceProfile, "accounting")
        ? [{ id: "invoice", label: t("overview.createMenu.invoice", { defaultValue: "Invoice" }), href: "/accounting?tab=invoices&create=1", icon: Receipt }]
        : []),
      ...(isWorkspaceSurfaceVisible(workspaceProfile, "crm")
        ? [{ id: "lead", label: t("overview.createMenu.lead", { defaultValue: "Lead" }), href: "/crm?tab=leads&create=1", icon: UserPlus }]
        : []),
    ],
    [t, workspaceProfile],
  )
  const createPrimaryAction = createMenuItems.length > 0 ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" data-testid="overview-create-menu">
          <Plus className="size-3.5" aria-hidden="true" />
          <span>{t("common.create", { defaultValue: "Create" })}</span>
          <ChevronDown className="size-3.5 opacity-75" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {createMenuItems.map((item) => {
          const Icon = item.icon
          return (
            <DropdownMenuItem
              key={item.id}
              data-testid={`overview-create-${item.id}`}
              onClick={() => router.push(item.href)}
            >
              <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span>{item.label}</span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : undefined

  return (
    <div className="space-y-(--group-gap)">
      <DashboardHeader
        title={t(overviewDashboardDefinition.titleKey)}
        description={companyName ? t("overview.financial.companyContext", { defaultValue: "Overview for {{company}}", company: companyName }) : t(overviewDashboardDefinition.descriptionKey)}
        primaryAction={createPrimaryAction}
        secondaryAction={compositionSlot}
        timeZone="UTC"
        timeRange={timeRange}
        onTimeRangeChange={setTimeRange}
        onExport={() => void handleDashboardExport()}
        exportDisabled={!exportGate.allowed}
        exportDisabledReason={exportGate.allowed ? undefined : exportGate.reason}
      />
      {invalidPeriod && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-(--panel-radius) border border-destructive/30 bg-destructive/8 px-3.5 py-2.5 text-sm text-destructive"><p>{salesState}</p><Button type="button" variant="outline" size="sm" onClick={() => setTimeRange("all")}>{t("common.historyPeriod.clear", { defaultValue: "Clear date range" })}</Button></div>}
      {isHydrated && !exportGate.allowed ? (
        <div
          role="status"
          data-testid="overview-export-blocked"
          className="rounded-(--panel-radius) border border-warning/35 bg-warning/8 px-3.5 py-2 text-sm text-foreground"
        >
          {exportGate.reason}
        </div>
      ) : null}
      {isHydrated ? (
        <div ref={dashboardGridRef} data-testid="overview-dashboard" className="flex flex-col gap-(--group-gap)">
          <section
            aria-label="Dashboard resource status"
            data-testid="overview-resource-status"
            className="flex flex-wrap items-center gap-1.5 empty:hidden"
          >
            {Object.entries(resourceStates).flatMap(([resource, state]) => {
              const label = resourceStatusLabel(state)
              return label ? [
                <p
                  key={resource}
                  data-resource={resource}
                  data-state={state}
                  className="inline-flex items-center gap-1 rounded-sm border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
                >
                  {formatResourceLabel(resource)}: {label}
                </p>,
              ] : []
            })}
          </section>
          {salesState ? (
            <p
              data-testid="overview-sales-trend-state"
              className="rounded-(--panel-radius) border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
            >
              Sales trend: {salesState}
            </p>
          ) : null}
          <ModulePageComposition
            moduleId="overview"
            pageId="dashboard"
            title={t(overviewDashboardDefinition.titleKey)}
            sections={compositionSections}
            actionTarget={compositionTarget}
            historyBounds={historyBounds}
            savedWidgetScopeNote={t("pageComposition.overviewScope", { defaultValue: "Saved widgets follow the operating company and selected date range. Open work and other current-state totals use the period stated on each built-in section." })}
          >
            <div className="flex flex-col gap-(--group-gap)">
              <div className="grid items-start gap-4 lg:grid-cols-3">
                <div className="min-w-0 lg:col-span-2">{ownerContent}</div>
                <div className="min-w-0">{activationContent}</div>
              </div>
              <DashboardGrid sections={keyMetrics} testId="overview-key-metrics" widgetTestIdPrefix="overview-widget" />
              <DashboardGrid sections={analysisSections} testId="overview-analysis" widgetTestIdPrefix="overview-widget" />
              {dailyWorkContent}
              <DashboardGrid sections={workSections} testId="overview-my-work" widgetTestIdPrefix="overview-widget" />
            </div>
          </ModulePageComposition>
          <details className="border-t pt-3 text-sm">
            <summary className="w-fit cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
              {t("overview.financial.dataNotes", { defaultValue: "How figures are calculated" })}
            </summary>
            <div className="mt-2 max-w-prose space-y-2">
              <p className="text-sm text-muted-foreground"><Link className="underline underline-offset-2" href="/settings?section=imports#available-history">{t("moduleInsights.availableHistory", { defaultValue: "Available history" })}</Link> · {t("overview.financial.historyLink", { defaultValue: "Inspect imported dates and source records awaiting review." })}</p>
              <p className="text-sm text-muted-foreground">{t("overview.financial.meaning", { defaultValue: "Confirmed order values are shown separately by transaction currency; they are not accounting revenue. Overdue invoices are posted customer invoices with an unpaid balance and a known due date before today." })}</p>
            </div>
          </details>
        </div>
      ) : (
        <OverviewDashboardSkeleton />
      )}
    </div>
  )
}
