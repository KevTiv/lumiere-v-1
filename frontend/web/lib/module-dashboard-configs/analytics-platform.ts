import type { TFunction } from "i18next"
import { businessWorkspaceNavigation } from "../business-workspace-navigation"
import {
  type ModuleConfig,
  financialReportsTableConfig,
  trialBalancesTableConfig,
  reportTemplatesTableConfig,
  scheduledReportsTableConfig,
  analyticsMetricsTableConfig,
  dashboardsTableConfig,
  dashboardWidgetsTableConfig,
  newFinancialReportForm,
  newReportTemplateForm,
  newScheduledReportForm,
  newAnalyticsMetricForm,
  newDashboardForm,
  newDashboardWidgetForm,
  subscriptionsTableConfig,
  subscriptionPlansTableConfig,
  subscriptionLinesTableConfig,
  subscriptionAmendmentsTableConfig,
  subscriptionUsageEventsTableConfig,
  subscriptionUsageChargesTableConfig,
  subscriptionRatingBacklogTableConfig,
  subscriptionPriceTiersTableConfig,
  subscriptionPastDueTableConfig,
  subscriptionDueToBillTableConfig,
  subscriptionBundlesTableConfig,
  subscriptionEntitlementsTableConfig,
  subscriptionPaymentIntentsTableConfig,
  createSubscriptionPriceTierForm,
  deferredRevenueSchedulesTableConfig,
  deferredRevenueLinesTableConfig,
  revenueRecognitionRulesTableConfig,
  newSubscriptionForm,
  newSubscriptionPlanForm,
  newDeferredRevenueScheduleForm,
  newRevenueRecognitionRuleForm,
  workflowsTableConfig,
  workflowVersionsTableConfig,
  workflowInstancesTableConfig,
  workflowTimersLateTableConfig,
  workflowOutboxDeadTableConfig,
  workflowMigrationPlansTableConfig,
  workflowMigrationResultsTableConfig,
  newWorkflowForm,
  newWorkflowMigrationPlanForm,
  mailMessagesTableConfig,
  mailMyNotificationsTableConfig,
  mailFollowersTableConfig,
  newMailMessageForm,
  subscribeToRecordForm,
} from "@lumiere/ui"

// ─── Reports ──────────────────────────────────────────────────────────────────

export const reportsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "reports",
  workspaceNav: businessWorkspaceNavigation("reports", t),
  title: t("reports.moduleTitle"),
  description: t("reports.moduleDescription"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("reports.tabs.dashboard"),
      type: "dashboard",
      sections: [
        {
          id: "rep-quick-actions-section",
          widgets: [
            {
              id: "rep-quick-actions",
              type: "quick-actions",
              title: t("reports.dashboard.quickActionsTitle"),
              width: "full",
              data: {
                columns: 6,
                actions: [
                  {
                    id: "generate_report",
                    label: t("reports.dashboard.quickActions.generate"),
                    icon: "plus",
                    color: "purple",
                  },
                  {
                    id: "new_template",
                    label: t("reports.dashboard.quickActions.newTemplate"),
                    icon: "template",
                    color: "blue",
                  },
                  {
                    id: "schedule_report",
                    label: t("reports.dashboard.quickActions.scheduleReport"),
                    icon: "calendar",
                    color: "teal",
                  },
                  {
                    id: "new_metric",
                    label: t("reports.dashboard.quickActions.newMetric"),
                    icon: "gauge",
                    color: "orange",
                  },
                  {
                    id: "new_dashboard",
                    label: t("reports.dashboard.quickActions.newDashboard"),
                    icon: "layout",
                    color: "green",
                  },
                  {
                    id: "new_widget",
                    label: t("reports.dashboard.quickActions.newWidget"),
                    icon: "widget",
                    color: "purple",
                  },
                ],
              },
            },
          ],
        },
        {
          id: "rep-kpis",
          widgets: [
            {
              id: "rep-stat-cards",
              type: "stat-cards",
              title: t("reports.dashboard.kpiTitle"),
              width: "full",
              data: {
                stats: [
                  { label: t("reports.dashboard.kpis.totalReports"), value: "0", icon: "BarChart2" },
                  { label: t("reports.dashboard.kpis.generated"), value: "0", icon: "CheckCircle" },
                  { label: t("reports.dashboard.kpis.exported"), value: "0", icon: "Download" },
                  { label: t("reports.dashboard.kpis.trialLines"), value: "0", icon: "Scale" },
                  { label: t("reports.dashboard.kpis.templates"), value: "0", icon: "template" },
                  { label: t("reports.dashboard.kpis.scheduled"), value: "0", icon: "Calendar" },
                  { label: t("reports.dashboard.kpis.metrics"), value: "0", icon: "gauge" },
                ],
              },
            },
          ],
        },
        {
          id: "rep-finance",
          widgets: [
            {
              id: "rep-pl-trend",
              type: "combo-chart",
              title: "Profit & Loss Trend",
              width: "2/3",
              data: {
                xAxisKey: "month",
                bars: [
                  { key: "revenue", label: "Income", color: "hsl(var(--chart-1))" },
                  { key: "expenses", label: "Expenses", color: "hsl(var(--chart-3))" },
                ],
                line: { key: "margin", label: "Net margin", color: "hsl(var(--chart-2))" },
                lineFormat: { kind: "percent" },
                values: [],
              },
            },
            {
              id: "rep-cash-runway",
              type: "radial-gauge",
              title: "Cash Runway",
              width: "1/3",
              data: { value: 0, max: 0, label: "months of runway", stats: [] },
            },
            {
              id: "rep-expense-breakdown",
              type: "ranked-bars",
              title: "Expense Breakdown (last 90 days)",
              width: "full",
              data: { items: [], maxItems: 8, emptyLabel: "No posted expenses in the last 90 days." },
            },
          ],
        },
      ],
    },
    {
      id: "owner-reports",
      label: t("reports.tabs.ownerReports"),
      type: "custom",
    },
    {
      id: "reports",
      label: t("reports.tabs.financialReports"),
      type: "entity",
      entityConfig: financialReportsTableConfig(t),
      createForm: newFinancialReportForm(t),
      createLabel: t("reports.createButton.generateReport"),
      createAction: "generateReport",
    },
    {
      id: "trial-balance",
      label: t("reports.tabs.trialBalance"),
      type: "entity",
      entityConfig: trialBalancesTableConfig(t),
    },
    {
      id: "report-templates",
      label: t("reports.tabs.reportTemplates"),
      type: "entity",
      entityConfig: reportTemplatesTableConfig(t),
      createForm: newReportTemplateForm(t),
      createLabel: t("reports.createButton.newTemplate"),
      createAction: "createReportTemplate",
    },
    {
      id: "scheduled-reports",
      label: t("reports.tabs.scheduledReports"),
      type: "entity",
      entityConfig: scheduledReportsTableConfig(t),
      createForm: newScheduledReportForm(t),
      createLabel: t("reports.createButton.scheduleReport"),
      createAction: "createScheduledReport",
    },
    {
      id: "analytics-metrics",
      label: t("reports.tabs.analyticsMetrics"),
      type: "entity",
      entityConfig: analyticsMetricsTableConfig(t),
      createForm: newAnalyticsMetricForm(t),
      createLabel: t("reports.createButton.newMetric"),
      createAction: "createAnalyticsMetric",
    },
    {
      id: "dashboards",
      label: t("reports.tabs.dashboards"),
      type: "entity",
      entityConfig: dashboardsTableConfig(t),
      createForm: newDashboardForm(t),
      createLabel: t("reports.actions.newDashboard"),
      createAction: "createDashboard",
    },
    {
      id: "dashboard-widgets",
      label: t("reports.tabs.dashboardWidgets"),
      type: "entity",
      entityConfig: dashboardWidgetsTableConfig(t),
      createForm: newDashboardWidgetForm(t),
      createLabel: t("reports.actions.newWidget"),
      createAction: "createDashboardWidget",
    },
    {
      id: "pivot-explorer",
      label: t("reports.tabs.pivotExplorer"),
      type: "custom",
    },
    {
      id: "statements",
      label: t("reports.tabs.statements", { defaultValue: "Statements" }),
      type: "custom",
    },
    {
      id: "vat-report",
      label: t("reports.tabs.vatReport"),
      type: "custom",
    },
    {
      id: "query-builder",
      label: t("reports.tabs.queryBuilder"),
      type: "custom",
    },
  ],
})

// ─── Subscriptions ────────────────────────────────────────────────────────────

export const subscriptionsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "subscriptions",
  title: "Subscriptions",
  description: "Recurring revenue, plans, and subscription management",
  defaultTab: "dashboard",
  workspaceNav: {
    workspaces: [
      { id: "overview", label: t("subscriptions.workflow.overview"), tabIds: ["dashboard"] },
      { id: "contracts", label: t("subscriptions.workflow.contracts"), tabIds: ["subscriptions", "plans"] },
      { id: "billing", label: t("subscriptions.workflow.billing"), tabIds: ["due-to-bill", "past-due", "payment-intents"] },
    ],
    overflowLabel: t("subscriptions.workflow.advanced"),
    overflow: [
      { id: "contract-details", label: t("subscriptions.workflow.contractDetails"), tabIds: ["lines", "amendments", "bundles", "entitlements"] },
      { id: "usage", label: t("subscriptions.workflow.usage"), tabIds: ["usage-events", "usage-charges", "rating-backlog", "price-tiers"] },
      { id: "revenue", label: t("subscriptions.workflow.revenue"), tabIds: ["deferred-schedules", "deferred-lines", "recognition-rules"] },
    ],
  },
  tabGroups: [
    { label: t("modules.tabGroups.subscriptions", { defaultValue: "Subscriptions" }), tabIds: ["subscriptions", "plans", "lines", "amendments", "bundles", "entitlements"] },
    { label: t("modules.tabGroups.billing", { defaultValue: "Billing" }), tabIds: ["usage-events", "usage-charges", "rating-backlog", "price-tiers", "due-to-bill", "past-due", "payment-intents"] },
    { label: t("modules.tabGroups.revenue", { defaultValue: "Revenue" }), tabIds: ["deferred-schedules", "deferred-lines", "recognition-rules"] },
  ],
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "sub-quick-actions-section",
          widgets: [
            {
              id: "sub-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: 2,
                actions: [
                  { id: "new_subscription", label: "New Subscription", icon: "plus", color: "green" },
                  { id: "new_plan", label: "New Plan", icon: "plus", color: "blue" },
                  {
                    id: "import_plan_csv",
                    label: t("subscriptions.dashboard.importPlanCsv"),
                    icon: "upload",
                    color: "purple",
                  },
                  {
                    id: "import_subscription_csv",
                    label: t("subscriptions.dashboard.importSubscriptionCsv"),
                    icon: "upload",
                    color: "orange",
                  },
                ],
              },
            },
          ],
        },
        {
          id: "sub-kpis",
          widgets: [
            {
              id: "sub-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Active Subscriptions", value: "0", icon: "RefreshCw" },
                  { label: "Total MRR", value: "$0", icon: "TrendingUp" },
                  { label: "Trial Subscriptions", value: "0", icon: "Clock" },
                  { label: "Plans Available", value: "0", icon: "Package" },
                ],
              },
            },
          ],
        },
        {
          id: "sub-charts",
          widgets: [
            {
              id: "sub-mrr-churn",
              type: "combo-chart",
              title: "MRR & churn estimate (current contract values)",
              width: "2/3",
              data: {
                xAxisKey: "month",
                bars: [
                  { key: "mrr", label: "MRR", color: "hsl(var(--chart-1))" },
                  { key: "newMrr", label: "New MRR", color: "hsl(var(--chart-2))" },
                ],
                line: { key: "churnRate", label: "Churn rate", color: "hsl(var(--destructive))" },
                lineFormat: { kind: "percent" },
                values: [],
              },
            },
            {
              id: "sub-plan-mix",
              type: "share-bar",
              title: "Plan Mix (active MRR)",
              width: "1/3",
              data: { segments: [], rows: [], emptyLabel: "No active paid subscriptions yet." },
            },
          ],
        },
      ],
    },
    {
      id: "subscriptions",
      label: "Subscriptions",
      type: "entity",
      entityConfig: subscriptionsTableConfig(t),
      createForm: newSubscriptionForm(t),
      createLabel: "New Subscription",
      createAction: "createSubscription",
      createPermission: { resource: "subscription", action: "create" },
    },
    {
      id: "plans",
      label: "Plans",
      type: "entity",
      entityConfig: subscriptionPlansTableConfig(t),
      createForm: newSubscriptionPlanForm(t),
      createLabel: "New Plan",
      createAction: "createPlan",
      createPermission: { resource: "subscription_plan", action: "create" },
    },
    {
      id: "lines",
      label: t("subscriptions.lines.tabLabel", { defaultValue: "Lines" }),
      type: "entity",
      entityConfig: subscriptionLinesTableConfig(t),
    },
    {
      id: "amendments",
      label: t("subscriptions.amendments.tabLabel", { defaultValue: "Amendments" }),
      type: "entity",
      entityConfig: subscriptionAmendmentsTableConfig(t),
    },
    {
      id: "usage-events",
      label: t("subscriptions.usageEvents.tabLabel", { defaultValue: "Usage events" }),
      type: "entity",
      entityConfig: subscriptionUsageEventsTableConfig(t),
    },
    {
      id: "usage-charges",
      label: t("subscriptions.usageCharges.tabLabel", { defaultValue: "Usage charges" }),
      type: "entity",
      entityConfig: subscriptionUsageChargesTableConfig(t),
    },
    {
      id: "rating-backlog",
      label: t("subscriptions.ratingBacklog.tabLabel", { defaultValue: "Rating backlog" }),
      type: "entity",
      entityConfig: subscriptionRatingBacklogTableConfig(t),
    },
    {
      id: "price-tiers",
      label: t("subscriptions.priceTiers.tabLabel", { defaultValue: "Price tiers" }),
      type: "entity",
      entityConfig: subscriptionPriceTiersTableConfig(t),
      createForm: createSubscriptionPriceTierForm(t),
      createLabel: "Add tier",
      createAction: "createPriceTier",
    },
    {
      id: "past-due",
      label: t("subscriptions.pastDue.tabLabel", { defaultValue: "Past due" }),
      type: "entity",
      entityConfig: subscriptionPastDueTableConfig(t),
    },
    {
      id: "due-to-bill",
      label: t("subscriptions.dueToBill.tabLabel", { defaultValue: "Due to bill" }),
      type: "entity",
      entityConfig: subscriptionDueToBillTableConfig(t),
    },
    {
      id: "bundles",
      label: t("subscriptions.bundles.tabLabel", { defaultValue: "Bundles" }),
      type: "entity",
      entityConfig: subscriptionBundlesTableConfig(t),
    },
    {
      id: "entitlements",
      label: t("subscriptions.entitlements.tabLabel", { defaultValue: "Entitlements" }),
      type: "entity",
      entityConfig: subscriptionEntitlementsTableConfig(t),
    },
    {
      id: "payment-intents",
      label: t("subscriptions.paymentIntents.tabLabel", { defaultValue: "Payment intents" }),
      type: "entity",
      entityConfig: subscriptionPaymentIntentsTableConfig(t),
    },
    {
      id: "deferred-schedules",
      label: "Deferred schedules",
      type: "entity",
      entityConfig: deferredRevenueSchedulesTableConfig(t),
      createForm: newDeferredRevenueScheduleForm(t),
      createLabel: "New schedule",
      createAction: "createDeferredSchedule",
    },
    {
      id: "deferred-lines",
      label: "Recognition lines",
      type: "entity",
      entityConfig: deferredRevenueLinesTableConfig(t),
    },
    {
      id: "recognition-rules",
      label: "Recognition rules",
      type: "entity",
      entityConfig: revenueRecognitionRulesTableConfig(t),
      createForm: newRevenueRecognitionRuleForm(t),
      createLabel: "New rule",
      createAction: "createRecognitionRule",
    },
  ],
})

// ─── Workflows ────────────────────────────────────────────────────────────────

export const workflowsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "workflows",
  title: "Workflows",
  description: "Automated business processes and workflow orchestration",
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.advanced"),
    workspaces: [
      { id: "overview", label: t("modules.workspaces.overview"), tabIds: ["dashboard"] },
      { id: "builder", label: t("workflows.builder.title"), tabIds: ["builder"] },
      { id: "workflows", label: "Workflows", tabIds: ["workflows", "versions"] },
      { id: "runs", label: "Runs & Schedules", tabIds: ["instances", "schedules"] },
      { id: "operations", label: t("modules.workspaces.operations"), tabIds: ["operations", "deadLetters", "migrations", "migrationResults"] },
    ],
  },
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "wf-quick-actions-section",
          widgets: [
            {
              id: "wf-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "workflow_builder", label: "New automation", icon: "template", color: "blue" },
                  { id: "new_workflow", label: "New Workflow", icon: "plus", color: "purple" },
                  { id: "import_workflow_csv", label: "Import CSV", icon: "upload", color: "teal" },
                ],
              },
            },
          ],
        },
        {
          id: "wf-kpis",
          widgets: [
            {
              id: "wf-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Active Workflows", value: "0", icon: "GitBranch" },
                  { label: "Running Instances", value: "0", icon: "Play" },
                  { label: "Completed", value: "0", icon: "CheckCircle" },
                  { label: "Cancelled", value: "0", icon: "XCircle" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "workflows",
      label: "Workflows",
      type: "entity",
      entityConfig: workflowsTableConfig(t),
      createForm: newWorkflowForm(t),
      createLabel: "New Workflow",
      createAction: "createWorkflow",
    },
    {
      id: "versions",
      label: "Versions",
      type: "entity",
      entityConfig: workflowVersionsTableConfig(t),
    },
    {
      id: "schedules",
      label: t("workflows.tabs.schedules", { defaultValue: "Schedules" }),
      type: "custom",
    },
    {
      id: "instances",
      label: "Instances",
      type: "entity",
      entityConfig: workflowInstancesTableConfig(t),
    },
    {
      id: "operations",
      label: "Operations",
      type: "entity",
      entityConfig: workflowTimersLateTableConfig(t),
    },
    {
      id: "deadLetters",
      label: "Dead letters",
      type: "entity",
      entityConfig: workflowOutboxDeadTableConfig(t),
    },
    {
      id: "migrations",
      label: "Migrations",
      type: "entity",
      entityConfig: workflowMigrationPlansTableConfig(t),
      createForm: newWorkflowMigrationPlanForm(t),
      createLabel: "New migration plan",
      createAction: "createMigrationPlan",
    },
    {
      id: "migrationResults",
      label: "Migration results",
      type: "entity",
      entityConfig: workflowMigrationResultsTableConfig(t),
    },
  ],
})

// ─── Messages ─────────────────────────────────────────────────────────────────

export const messagesModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "messages",
  workspaceNav: businessWorkspaceNavigation("messages", t),
  title: "Messages",
  description: "Internal messages, email threads, and notifications",
  defaultTab: "messages",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "msg-quick-actions-section",
          widgets: [
            {
              id: "msg-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "new_message", label: "New Message", icon: "plus", color: "blue" },
                  { id: "subscribe_record", label: "Subscribe to record", icon: "users", color: "green" },
                  { id: "unsubscribe_record", label: "Unsubscribe", icon: "refresh", color: "orange" },
                ],
              },
            },
          ],
        },
        {
          id: "msg-kpis",
          widgets: [
            {
              id: "msg-stat-cards",
              type: "stat-cards",
              title: "Key Metrics",
              width: "full",
              data: {
                stats: [
                  { label: "Total Messages", value: "0", icon: "MessageSquare" },
                  { label: "Emails", value: "0", icon: "Mail" },
                  { label: "Comments", value: "0", icon: "MessageCircle" },
                  { label: "Notifications", value: "0", icon: "Bell" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "messages",
      label: t("productivity.navigation.conversations", { defaultValue: "Conversations" }),
      type: "entity",
      entityConfig: mailMessagesTableConfig(t),
      createForm: newMailMessageForm(t),
      createLabel: "New Message",
      createAction: "createMessage",
    },
    {
      id: "message-batches",
      label: "Message batches",
      type: "custom",
    },
    {
      id: "notifications",
      label: t("messages.notifications.tabLabel"),
      type: "entity",
      entityConfig: mailMyNotificationsTableConfig(t),
    },
    {
      id: "followers",
      label: t("productivity.navigation.following", { defaultValue: "Following" }),
      type: "entity",
      entityConfig: mailFollowersTableConfig(t),
      createForm: subscribeToRecordForm(t),
      createLabel: "Subscribe",
      createAction: "subscribeToRecord",
    },
  ],
})
