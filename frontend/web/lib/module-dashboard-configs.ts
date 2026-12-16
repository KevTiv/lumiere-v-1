import { i18n as uiI18n } from "@lumiere/i18n"
import type { TFunction } from "i18next"
import { accountingWorkspaceNavigation } from "./accounting-workspace-navigation"
import { businessWorkspaceNavigation } from "./business-workspace-navigation"
import { chartAccountPrimaryLabel, contactPrimaryLabel, inventoryProductPrimaryLabel, proposalPrimaryLabel, saleOrderPrimaryLabel } from "@lumiere/stdb/read-models"
import type { DashboardConfig, ModuleConfig } from "@lumiere/ui"
import {
  proposalsTableConfig,
  proposalTemplatesTableConfig,
  newProposalForm,
  posTerminalsAdminTableConfig,
  fleetVehiclesTableConfig,
  fleetServiceRecordsTableConfig,
  fleetInspectionsTableConfig,
  newFleetVehicleForm,
  assignFleetDriverForm,
  recordFleetServiceForm,
  recordFleetInspectionForm,
  type FleetFormOption,
} from "@lumiere/ui"
import {
  buildAccountsTableConfig,
  journalEntriesTableConfig,
  taxesTableConfig,
  budgetsTableConfig,
  analyticAccountsTableConfig,
  newAccountForm,
  newInvoiceForm,
  newBillForm,
  newJournalEntryForm,
  newTaxForm,
  newBudgetForm,
  newFiscalYearForm,
  newAnalyticAccountForm,
  newAnalyticLineForm,
  newAnalyticDistributionModelForm,
  bankStatementsTableConfig,
  reconciliationWidgetsTableConfig,
  newReconciliationWidgetForm,
  fixedAssetsTableConfig,
  accountPaymentsTableConfig,
  paymentTermsTableConfig,
  paymentTermLinesTableConfig,
  newAccountPaymentForm,
  newPaymentTermForm,
  newPaymentTermLineForm,
  analyticLinesTableConfig,
  analyticDistributionModelsTableConfig,
  fiscalYearsTableConfig,
  accountPeriodsTableConfig,
  newAccountPeriodForm,
  intercompanyRulesTableConfig,
  intercompanyTransactionsTableConfig,
  saleOrdersTableConfig,
  saleOrderLinesTableConfig,
  pricelistsTableConfig,
  pricelistItemsTableConfig,
  deliveriesTableConfig,
  salesFulfillmentTableConfig,
  salesReturnsTableConfig,
  deliveryPriceRulesTableConfig,
  deliveryCarriersTableConfig,
  shippingMethodsTableConfig,
  posPaymentMethodsTableConfig,
  posLoyaltyProgramsTableConfig,
  posLoyaltyCardsTableConfig,
  newSaleOrderForm,
  newPricelistForm,
  newPickingBatchForm,
  newDeliveryPriceRuleForm,
  newDeliveryCarrierForm,
  newShippingMethodForm,
  newPosPaymentMethodForm,
  newLoyaltyProgramForm,
  newLoyaltyCardForm,
  leadsTableConfig,
  opportunitiesTableConfig,
  opportunityLinesTableConfig,
  contactsTableConfig,
  newLeadForm,
  newOpportunityForm,
  newContactForm,
  activitiesTableConfig,
  newActivityForm,
  projectsTableConfig,
  tasksTableConfig,
  timesheetsTableConfig,
  rateCardsTableConfig,
  newProjectForm,
  newTaskForm,
  newProjectRateCardForm,
  productsTableConfig,
  stockQuantsTableConfig,
  transfersTableConfig,
  warehousesTableConfig,
  inventoryAdjustmentsTableConfig,
  newProductForm,
  newWarehouseForm,
  newTransferForm,
  newInventoryAdjustmentForm,
  stockLocationsTableConfig,
  productionLotsTableConfig,
  stockProductionSerialsTableConfig,
  qualityChecksTableConfig,
  cycleCountsTableConfig,
  pickingWavesTableConfig,
  stockPackagesTableConfig,
  warehouseTasksTableConfig,
  stockRoutesTableConfig,
  stockRulesTableConfig,
  stockMovesTableConfig,
  inventoryValuationsTableConfig,
  replenishmentRulesTableConfig,
  productCategoriesTableConfig,
  barcodeRulesTableConfig,
  adjustmentReasonsTableConfig,
  barcodeNomenclaturesTableConfig,
  traceabilityRecordsTableConfig,
  traceabilityReportsTableConfig,
  newStockLocationForm,
  newStockQuantForm,
  newProductCategoryForm,
  newBarcodeRuleForm,
  newAdjustmentReasonForm,
  newTraceabilityRecordForm,
  newTraceabilityReportForm,
  purchaseOrdersTableConfig,
  purchaseOrderLinesTableConfig,
  purchaseRequisitionsTableConfig,
  newPurchaseOrderForm,
  newPurchaseRequisitionForm,
  vendorsTableConfig,
  partnerBanksTableConfig,
  newPartnerBankForm,
  manufacturingOrdersTableConfig,
  bomsTableConfig,
  bomLinesTableConfig,
  bomByproductsTableConfig,
  workordersTableConfig,
  workcentersTableConfig,
  routingOperationsTableConfig,
  newManufacturingOrderForm,
  newBomForm,
  newWorkcenterForm,
  employeesTableConfig,
  departmentsTableConfig,
  leaveRequestsTableConfig,
  leaveAllocationsTableConfig,
  contractsTableConfig,
  payslipsTableConfig,
  newEmployeeForm,
  newLeaveRequestForm,
  newContractForm,
  newPayslipForm,
  jobPositionsTableConfig,
  newJobPositionForm,
  leaveTypesTableConfig,
  payrollStructuresTableConfig,
  salaryRulesTableConfig,
  attendanceTableConfig,
  onboardingTemplatesTableConfig,
  newLeaveTypeForm,
  newPayrollStructureForm,
  newSalaryRuleForm,
  newAttendancePunchForm,
  documentsTableConfig,
  knowledgeArticlesTableConfig,
  knowledgeCategoriesTableConfig,
  documentFoldersTableConfig,
  documentProcessingJobsTableConfig,
  documentAiInsightsTableConfig,
  documentsRecycleBinTableConfig,
  documentTemplatesTableConfig,
  mailTemplatesTableConfig,
  newDocumentForm,
  newKnowledgeArticleForm,
  newKnowledgeCategoryForm,
  newDocumentFolderForm,
  newDocumentProcessingJobForm,
  newDocumentTemplateForm,
  newMailTemplateForm,
  calendarEventsTableConfig,
  newCalendarEventForm,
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
  expensesTableConfig,
  expenseSheetsTableConfig,
  newExpenseForm,
  newExpenseSheetForm,
  helpdeskTicketsTableConfig,
  helpdeskTeamsTableConfig,
  helpdeskStagesTableConfig,
  helpdeskSlasTableConfig,
  newHelpdeskTicketForm,
  newHelpdeskTeamForm,
  newHelpdeskStageForm,
  newHelpdeskSlaForm,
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
  iotPairingTokensTableConfig,
  iotHubsTableConfig,
  iotDevicesTableConfig,
  iotActionsTableConfig,
  iotTelemetryTableConfig,
  iotAlertsTableConfig,
  iotThresholdsTableConfig,
  newIotHubForm,
  newIotDeviceForm,
} from "@lumiere/ui"

// ─── Accounting ──────────────────────────────────────────────────────────────

export const accountingDashboard: DashboardConfig = {
  id: "accounting",
  get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accounting.title") },
  get description() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accounting.description") },
  sections: [
    {
      id: "acc-quick-actions-section",
      widgets: [
        {
          id: "acc-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_invoice", get label() { return uiI18n.t("accounting.actions.newInvoice") }, icon: "file", color: "blue" },
              { id: "create_bill", get label() { return uiI18n.t("accounting.actions.newBill") }, icon: "download", color: "orange" },
              { id: "journal_entry", get label() { return uiI18n.t("accounting.journalEntries.types.entry") }, icon: "plus", color: "green" },
              { id: "create_tax", get label() { return uiI18n.t("accounting.forms.newTax.submitLabel") }, icon: "settings", color: "purple" },
              { id: "currency_rate", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.currencyRate.label") }, icon: "gauge", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "accounting-kpis",
      widgets: [
        {
          id: "acc-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("accounting.dashboard.accountsReceivable") }, value: "—", icon: "TrendingUp" },
              { get label() { return uiI18n.t("accounting.dashboard.accountsPayable") }, value: "—", icon: "TrendingDown" },
              { get label() { return uiI18n.t("accounting.dashboard.cashBalance") }, value: "—", icon: "DollarSign" },
              { get label() { return uiI18n.t("accounting.dashboard.revenue") }, value: "—", icon: "BarChart2" },
              { get label() { return uiI18n.t("accounting.dashboard.invoicesIssued") }, value: "—", icon: "FileText" },
              { get label() { return uiI18n.t("accounting.dashboard.paymentsReceived") }, value: "—", icon: "dollar" },
            ],
          },
        },
      ],
    },
    {
      id: "accounting-trends",
      widgets: [
        {
          id: "acc-revenue-expenses",
          type: "combo-chart",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accRevenueExpenses.title") },
          width: "2/3",
          data: {
            xAxisKey: "month",
            bars: [
              { key: "revenue", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.revenue.label") }, color: "hsl(var(--chart-1))" },
              { key: "expenses", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.expenses.label") }, color: "hsl(var(--chart-3))" },
            ],
            line: { key: "net", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.net.label") }, color: "hsl(var(--chart-2))" },
            lineAxis: "left",
            values: [],
          },
        },
        {
          id: "acc-collection-rate",
          type: "radial-gauge",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accCollectionRate.title") },
          width: "1/3",
          data: { value: 0, max: 0, get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accCollectionRate.label") }, stats: [] },
        },
        {
          id: "acc-aging-share",
          type: "share-bar",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accAgingShare.title") },
          width: "1/2",
          data: {
            segments: [
              { key: "Current", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.current.label") }, color: "hsl(var(--chart-2))" },
              { key: "1-30", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.130.label") }, color: "hsl(var(--chart-1))" },
              { key: "31-60", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.3160.label") }, color: "hsl(var(--chart-3))" },
              { key: "61-90", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.6190.label") }, color: "hsl(var(--chart-4))" },
              { key: "90+", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.90.label") }, color: "hsl(var(--destructive))" },
            ],
            rows: [],
            emptyLabel: "No open invoices or bills in this company.",
          },
        },
        {
          id: "acc-top-customers",
          type: "ranked-bars",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accTopCustomers.title") },
          width: "1/2",
          data: { items: [], emptyLabel: "No posted invoices in this period." },
        },
        {
          id: "acc-cash-movements",
          type: "step-chart",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accCashMovements.title") },
          width: "full",
          data: {
            xAxisKey: "week",
            series: { key: "net", get label() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.net.labelnetCash") }, color: "hsl(var(--chart-1))" },
            values: [],
            reference: { value: 0, label: "0" },
          },
        },
        {
          id: "acc-recent-invoices",
          type: "tabbed-table",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accRecentInvoices.title") },
          width: "full",
          data: { tabs: [], columns: [], rows: [] },
        },
      ],
    },
    {
      id: "accounting-detail",
      widgets: [
        {
          id: "acc-overdue",
          type: "overdue-invoices",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accOverdue.title") },
          width: "1/3",
          data: { count: 0, totalAmount: 0, oldestDays: 0 },
        },
        {
          id: "acc-cashflow",
          type: "cash-flow",
          get title() { return uiI18n.t("accounting.overview.cashFlow") },
          width: "1/3",
          data: { arTotal: 0, apTotal: 0, netPosition: 0 },
        },
        {
          id: "acc-budget",
          type: "budget-progress",
          get title() { return uiI18n.t("accounting.overview.budgetVsActual") },
          width: "1/3",
          data: { budgets: [] },
        },
        {
          id: "acc-balances",
          type: "account-balance",
          get title() { return uiI18n.t("accounting.builtIn.moduleDashboardConfigs.accountingDashboard.accBalances.title") },
          width: "1/2",
          data: { accounts: [] },
        },
        {
          id: "acc-tax-deadlines",
          type: "tax-deadline",
          get title() { return uiI18n.t("accounting.taxDeadlines.title") },
          width: "1/2",
          data: { deadlines: [] },
        },
      ],
    },
  ],
}

export const accountingModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "accounting",
  workBoard: { scope: "accounting", sources: ["workflow", "activities"], label: t("workBoard.kanban") },
  title: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.accounting.title"),
  description: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.accounting.description"),
  defaultTab: "dashboard",
  workspaceNav: accountingWorkspaceNavigation(t),
  tabGroups: [
    { label: t("accounting.navigation.receivables", { defaultValue: "Receivables" }), tabIds: ["invoices", "credit-control"] },
    { label: t("accounting.navigation.payables", { defaultValue: "Payables" }), tabIds: ["bills"] },
    { label: t("accounting.navigation.cashBank", { defaultValue: "Cash & Bank" }), tabIds: ["payments", "payment-operations", "bank-statements", "reconciliation-widgets", "fx-revaluation"] },
    { label: t("modules.tabGroups.ledger", { defaultValue: "Ledger" }), tabIds: ["journal-entries", "move-lines", "budgets", "analytic", "analytic-lines", "analytic-distribution"] },
    { label: t("accounting.navigation.assets", { defaultValue: "Assets" }), tabIds: ["fixed-assets", "amortization"] },
    { label: t("modules.tabGroups.close", { defaultValue: "Close" }), tabIds: ["period-close", "consolidation", "intercompany-transactions"] },
    { label: t("modules.tabGroups.setup", { defaultValue: "Setup" }), tabIds: ["accounts", "account-journals", "fiscal-years", "account-periods", "taxes", "tax-groups", "tax-jurisdictions", "tax-schedules", "tax-deadlines", "payment-terms", "payment-term-lines", "intercompany-rules"] },
  ],
  tabs: [
    {
      id: "dashboard",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: accountingDashboard.sections,
    },
    {
      id: "accounts",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.accounts.label"),
      type: "entity",
      entityConfig: buildAccountsTableConfig({
        formatAccountDisplayName: chartAccountPrimaryLabel,
      }),
      createForm: newAccountForm(t),
      createLabel: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.accounts.createLabel"),
      createAction: "createAccount",
    },
    {
      id: "journal-entries",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.journalEntries.label"),
      type: "entity",
      entityConfig: journalEntriesTableConfig,
      createForm: newJournalEntryForm(t),
      createLabel: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.journalEntries.createLabel"),
      createAction: "createMove",
    },
    {
      id: "invoices",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.invoices.label"),
      type: "entity",
      entityConfig: journalEntriesTableConfig,
      createForm: newInvoiceForm(t),
      createLabel: t("accounting.actions.newInvoice"),
      createAction: "createInvoice",
      createPermission: { resource: "account_move", action: "create" },
    },
    {
      id: "bills",
      label: t("accounting.insights.bills"),
      type: "entity",
      entityConfig: journalEntriesTableConfig,
      createForm: newBillForm(t),
      createLabel: t("accounting.actions.newBill"),
      createAction: "createBill",
      createPermission: { resource: "account_move", action: "create" },
    },
    {
      id: "taxes",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.taxes.label"),
      type: "entity",
      entityConfig: taxesTableConfig,
      createForm: newTaxForm(t),
      createLabel: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.taxes.createLabel"),
      createAction: "createTax",
    },
    {
      id: "payments",
      label: t("accounting.tabs.payments"),
      type: "entity",
      entityConfig: accountPaymentsTableConfig(t),
      createForm: newAccountPaymentForm(t),
      createLabel: t("accounting.actions.newPayment"),
      createAction: "createAccountPayment",
    },
    {
      id: "payment-operations",
      label: t("accounting.tabs.operationalPayments"),
      type: "custom",
    },
    {
      id: "tax-groups",
      label: t("accounting.tabs.taxGroups", { defaultValue: "Tax Groups" }),
      type: "entity",
      entityConfig: { id: "tax-groups-table", title: "", view: { mode: "table", rowKey: "id", columns: [] } },
    },
    {
      id: "tax-jurisdictions",
      label: t("accounting.tabs.taxJurisdictions", { defaultValue: "Tax Jurisdictions" }),
      type: "entity",
      entityConfig: { id: "tax-jurisdictions-table", title: "", view: { mode: "table", rowKey: "id", columns: [] } },
    },
    {
      id: "tax-schedules",
      label: t("accounting.tabs.taxSchedules", { defaultValue: "Tax Schedules" }),
      type: "entity",
      entityConfig: { id: "tax-schedules-table", title: "", view: { mode: "table", rowKey: "id", columns: [] } },
    },
    {
      id: "tax-deadlines",
      label: t("accounting.tabs.taxDeadlines", { defaultValue: "Tax Deadlines" }),
      type: "entity",
      entityConfig: { id: "tax-deadlines-table", title: "", view: { mode: "table", rowKey: "id", columns: [] } },
    },
    {
      id: "payment-terms",
      label: t("accounting.tabs.paymentTerms"),
      type: "entity",
      entityConfig: paymentTermsTableConfig(t),
      createForm: newPaymentTermForm(t),
      createLabel: t("accounting.actions.newPaymentTerm"),
      createAction: "createPaymentTerm",
    },
    {
      id: "payment-term-lines",
      label: t("accounting.tabs.paymentTermLines"),
      type: "entity",
      entityConfig: paymentTermLinesTableConfig(t),
      createForm: newPaymentTermLineForm(t),
      createLabel: t("accounting.actions.newPaymentTermLine"),
      createAction: "createPaymentTermLine",
    },
    {
      id: "budgets",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.budgets.label"),
      type: "entity",
      entityConfig: budgetsTableConfig,
      createForm: newBudgetForm(t),
      createLabel: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.budgets.createLabel"),
      createAction: "createBudget",
    },
    {
      id: "analytic",
      label: t("accounting.tabs.analyticAccounts"),
      type: "entity",
      entityConfig: analyticAccountsTableConfig,
      createForm: newAnalyticAccountForm(t),
      createLabel: t("accounting.actions.newAnalyticAccount"),
      createAction: "createAnalyticAccount",
    },
    {
      id: "analytic-lines",
      label: t("accounting.tabs.analyticLines"),
      type: "entity",
      entityConfig: analyticLinesTableConfig(t),
      createForm: newAnalyticLineForm(t),
      createLabel: t("accounting.actions.newAnalyticLine"),
      createAction: "createAnalyticLine",
    },
    {
      id: "analytic-distribution",
      label: t("accounting.tabs.analyticDistribution"),
      type: "entity",
      entityConfig: analyticDistributionModelsTableConfig(t),
      createForm: newAnalyticDistributionModelForm(t),
      createLabel: t("accounting.actions.newAnalyticDistribution"),
      createAction: "createAnalyticDistributionModel",
    },
    {
      id: "bank-statements",
      label: t("accounting.entities.bankStatements.title"),
      type: "entity",
      entityConfig: bankStatementsTableConfig(t),
    },
    {
      id: "reconciliation-widgets",
      label: t("accounting.tabs.reconciliationWidgets"),
      type: "entity",
      entityConfig: reconciliationWidgetsTableConfig(t),
      createForm: newReconciliationWidgetForm(t),
      createLabel: t("accounting.actions.newReconciliationWidget"),
      createAction: "createReconciliationWidget",
    },
    {
      id: "fixed-assets",
      label: t("accounting.builtIn.moduleDashboardConfigs.accountingModuleConfig.fixedAssets.label"),
      type: "entity",
      entityConfig: fixedAssetsTableConfig(t),
    },
    {
      id: "fiscal-years",
      label: t("accounting.tabs.fiscalYears"),
      type: "entity",
      entityConfig: fiscalYearsTableConfig(t),
      createForm: newFiscalYearForm(t),
      createLabel: t("accounting.actions.newFiscalYear"),
      createAction: "createFiscalYear",
    },
    {
      id: "account-periods",
      label: t("accounting.tabs.accountPeriods"),
      type: "entity",
      entityConfig: accountPeriodsTableConfig(t),
      createForm: newAccountPeriodForm(t),
      createLabel: t("accounting.actions.newAccountPeriod"),
      createAction: "createAccountPeriod",
    },
    {
      id: "fx-revaluation",
      label: t("accounting.fxRevaluation.tabLabel"),
      type: "custom" as const,
    },
    {
      id: "credit-control",
      label: t("accounting.creditControl.tabLabel"),
      type: "custom" as const,
    },
    {
      id: "amortization",
      label: t("accounting.amortization.tabLabel"),
      type: "custom" as const,
    },
    {
      id: "consolidation",
      label: t("accounting.consolidation.tabLabel"),
      type: "custom" as const,
    },
    {
      id: "intercompany-rules",
      label: t("accounting.entities.intercompanyRules.title"),
      type: "entity",
      entityConfig: intercompanyRulesTableConfig(t),
    },
    {
      id: "intercompany-transactions",
      label: t("accounting.entities.intercompanyTransactions.title"),
      type: "entity",
      entityConfig: intercompanyTransactionsTableConfig(t),
    },
  ],
})

// ─── Sales ────────────────────────────────────────────────────────────────────

export const salesDashboard: DashboardConfig = {
  id: "sales",
  get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.sales.title") },
  get description() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.sales.description") },
  sections: [
    {
      id: "sales-quick-actions-section",
      widgets: [
        {
          id: "sales-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_sale_order", get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.createSaleOrder.label") }, icon: "file", color: "blue" },
              { id: "create_pricelist", get label() { return uiI18n.t("sales.forms.newPricelist.title") }, icon: "settings", color: "purple" },
              { id: "new_delivery", get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.newDelivery.label") }, icon: "package", color: "green" },
              { id: "view_pipeline", get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.viewPipeline.label") }, icon: "trending", color: "teal" },
              {
                id: "create_commission_plan",
                get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.createCommissionPlan.label") },
                icon: "users",
                color: "orange",
              },
              {
                id: "create_sale_contract",
                get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.createSaleContract.label") },
                icon: "file",
                color: "teal",
              },
              {
                id: "create_integration_intent",
                get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.createIntegrationIntent.label") },
                icon: "settings",
                color: "green",
              },
            ],
          },
        },
      ],
    },
    {
      id: "sales-kpis",
      widgets: [
        {
          id: "sales-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesStatCards.label") }, value: "—", icon: "TrendingUp" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesStatCards.labelordersClosed") }, value: "—", icon: "ShoppingCart" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesStatCards.labelavgDealSize") }, value: "—", icon: "DollarSign" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesStatCards.labelwinRate") }, value: "—", icon: "Target" },
            ],
          },
        },
      ],
    },
    {
      id: "sales-exception-queues",
      get title() { return uiI18n.t("sales.dashboard.exceptionQueues") },
      widgets: [
        {
          id: "sales-exception-queue-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.label") }, value: "—", icon: "FileText", testId: "sales-queue-to-approve" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.labelsentQuotations") }, value: "—", icon: "CheckCircle", testId: "sales-queue-sent" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.labelcreditHolds") }, value: "—", icon: "AlertCircle", testId: "sales-queue-credit" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.labelreturnsToReceive") }, value: "—", icon: "package", testId: "sales-queue-returns" },
              { get label() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesExceptionQueueCards.labelopenDeliveries") }, value: "—", icon: "cart", testId: "sales-queue-pickings" },
            ],
          },
        },
      ],
    },
    {
      id: "sales-charts",
      get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesCharts.title") },
      widgets: [
        {
          id: "sales-revenue-trend",
          type: "area-chart",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesRevenueTrend.title") },
          width: "2/3",
          data: {
            xAxisKey: "month",
            series: [
              { name: "Revenue", get label() { return uiI18n.t("sales.dashboard.series.revenue") }, color: "#6366f1" },
              { name: "Target", get label() { return uiI18n.t("sales.dashboard.series.target") }, color: "#94a3b8" },
            ],
            values: [],
          },
        },
        {
          id: "sales-by-rep",
          type: "metrics",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesByRep.title") },
          width: "1/3",
          data: { metrics: [] },
        },
        {
          id: "sales-orders-by-state",
          type: "donut-chart",
          get title() { return uiI18n.t("sales.dashboard.ordersByState") },
          width: "1/3",
          data: { segments: [] },
        },
      ],
    },
    {
      id: "sales-breakdown",
      get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesBreakdown.title") },
      widgets: [
        {
          id: "sales-by-product",
          type: "bar-chart",
          get title() { return uiI18n.t("sales.builtIn.moduleDashboardConfigs.salesDashboard.salesByProduct.title") },
          width: "full",
          data: {
            categoryKey: "product",
            series: [{ name: "Revenue", get label() { return uiI18n.t("sales.dashboard.series.revenue") }, color: "#6366f1" }],
            values: [],
          },
        },
      ],
    },
  ],
}

export const salesModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "sales",
  workBoard: { scope: "sales", sources: ["workflow", "activities"], label: t("workBoard.kanban") },
  workspaceNav: businessWorkspaceNavigation("sales", t),
  title: t("sales.builtIn.moduleDashboardConfigs.salesModuleConfig.sales.title"),
  description: t("sales.builtIn.moduleDashboardConfigs.salesModuleConfig.sales.description"),
  defaultTab: "orders",
  tabs: [
    {
      id: "dashboard",
      label: t("sales.builtIn.moduleDashboardConfigs.salesModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: salesDashboard.sections,
    },
    {
      id: "ops",
      label: t("sales.tabs.ops", { defaultValue: "Needs attention" }),
      type: "custom" as const,
    },
    {
      id: "orders",
      label: t("sales.workspace.quotationsAndOrders", { defaultValue: "Quotations & orders" }),
      type: "entity",
      entityConfig: saleOrdersTableConfig(t, {
        formatSaleOrderDisplayName: saleOrderPrimaryLabel,
      }),
      createForm: newSaleOrderForm(t),
      createLabel: t("sales.workspace.newQuotation", { defaultValue: "New quotation" }),
      createAction: "createSaleOrder",
      createPermission: { resource: "sale_order", action: "create" },
    },
    {
      id: "order-lines",
      label: t("sales.orderLines.title"),
      type: "entity",
      entityConfig: saleOrderLinesTableConfig(t),
    },
    {
      id: "pricelists",
      label: t("sales.pricelists.title"),
      type: "entity",
      entityConfig: pricelistsTableConfig(t),
      createForm: newPricelistForm(t),
      createLabel: t("sales.forms.newPricelist.title"),
      createAction: "createPricelist",
      createPermission: { resource: "pricelist", action: "create" },
    },
    {
      id: "pricelist-items",
      label: t("sales.pricelistItems.tabLabel"),
      type: "entity",
      entityConfig: pricelistItemsTableConfig(t),
    },
    {
      id: "deliveries",
      label: t("sales.builtIn.moduleDashboardConfigs.salesModuleConfig.deliveries.label"),
      type: "entity",
      entityConfig: deliveriesTableConfig(t),
      createForm: newPickingBatchForm(t),
      createLabel: t("sales.forms.newPickingBatch.createButton"),
      createAction: "createPickingBatch",
    },
    {
      id: "fulfillment",
      label: t("sales.tabs.fulfillment"),
      type: "entity",
      entityConfig: salesFulfillmentTableConfig(t),
    },
    {
      id: "returns",
      label: t("sales.tabs.returns"),
      type: "entity",
      entityConfig: salesReturnsTableConfig(t),
    },
    {
      id: "invoices",
      label: t("sales.tabs.invoices"),
      type: "custom" as const,
    },
    {
      id: "commission-plans",
      label: t("sales.tabs.commissionPlans", { defaultValue: "Commission plans" }),
      type: "custom" as const,
    },
    {
      id: "delivery-price-rules",
      label: t("sales.tabs.deliveryPriceRules"),
      type: "entity",
      entityConfig: deliveryPriceRulesTableConfig(t),
      createForm: newDeliveryPriceRuleForm(t),
      createLabel: t("sales.tabs.createDeliveryPriceRule"),
      createAction: "createDeliveryPriceRule",
    },
    {
      id: "delivery-carriers",
      label: t("sales.tabs.deliveryCarriers"),
      type: "entity",
      entityConfig: deliveryCarriersTableConfig(t),
      createForm: newDeliveryCarrierForm(t),
      createLabel: t("sales.tabs.createDeliveryCarrier"),
      createAction: "createDeliveryCarrier",
    },
    {
      id: "shipping-methods",
      label: t("sales.tabs.shippingMethods"),
      type: "entity",
      entityConfig: shippingMethodsTableConfig(t),
      createForm: newShippingMethodForm(t),
      createLabel: t("sales.tabs.createShippingMethod"),
      createAction: "createShippingMethod",
    },
    {
      id: "pos-payment-methods",
      label: t("sales.tabs.posPaymentMethods"),
      type: "entity",
      entityConfig: posPaymentMethodsTableConfig(t),
      createForm: newPosPaymentMethodForm(t),
      createLabel: t("sales.tabs.createPaymentMethod"),
      createAction: "createPaymentMethod",
    },
    {
      id: "loyalty-programs",
      label: t("sales.tabs.loyaltyPrograms"),
      type: "entity",
      entityConfig: posLoyaltyProgramsTableConfig(t),
      createForm: newLoyaltyProgramForm(t),
      createLabel: t("sales.tabs.createLoyaltyProgram"),
      createAction: "createLoyaltyProgram",
    },
    {
      id: "loyalty-cards",
      label: t("sales.tabs.loyaltyCards"),
      type: "entity",
      entityConfig: posLoyaltyCardsTableConfig(t),
      createForm: newLoyaltyCardForm(t),
      createLabel: t("sales.tabs.createLoyaltyCard"),
      createAction: "createLoyaltyCard",
    },
  ],
})

// ─── CRM ──────────────────────────────────────────────────────────────────────

export const crmDashboard: DashboardConfig = {
  id: "crm",
  get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crm.title") },
  get description() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crm.description") },
  sections: [
    {
      id: "crm-quick-actions-section",
      widgets: [
        {
          id: "crm-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_lead", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.createLead.label") }, icon: "plus", color: "blue" },
              { id: "create_opportunity", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.createOpportunity.label") }, icon: "trending", color: "green" },
              { id: "create_contact", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.createContact.label") }, icon: "users", color: "teal" },
              { id: "log_activity", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.logActivity.label") }, icon: "bell", color: "orange" },
              { id: "create_forecast_snapshot", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.createForecastSnapshot.label") }, icon: "trending", color: "purple" },
            ],
          },
        },
      ],
    },
    {
      id: "crm-kpis",
      widgets: [
        {
          id: "crm-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("crm.dashboard.activeLeads") }, value: "—", icon: "Users" },
              { get label() { return uiI18n.t("crm.dashboard.pipelineValue") }, value: "—", icon: "TrendingUp" },
              { get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmStatCards.label") }, value: "—", icon: "Target" },
              { get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmStatCards.labelchurnRate") }, value: "—", icon: "UserMinus" },
            ],
          },
        },
      ],
    },
    {
      id: "crm-pipeline",
      get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmPipeline.title") },
      widgets: [
        {
          id: "crm-by-stage",
          type: "bar-chart",
          get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmByStage.title") },
          width: "1/2",
          data: {
            categoryKey: "stage",
            layout: "horizontal",
            series: [{ name: "Count", get label() { return uiI18n.t("crm.dashboard.series.count") }, color: "#6366f1" }],
            values: [],
          },
        },
        {
          id: "crm-opportunity-funnel",
          type: "funnel-chart",
          get title() { return uiI18n.t("crm.dashboard.opportunityFunnel") },
          width: "1/2",
          data: { stages: [] },
        },
        {
          id: "crm-pipeline-health",
          type: "metrics",
          get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmPipelineHealth.title") },
          width: "1/2",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "crm-activity",
      get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmActivity.title") },
      widgets: [
        {
          id: "crm-recent-contacts",
          type: "table",
          get title() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.crmRecentContacts.title") },
          width: "full",
          data: {
            columns: [
              { key: "name", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.name.label") } },
              { key: "company", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.company.label") } },
              { key: "stage", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.stage.label") } },
              { key: "value", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.value.label") }, align: "right" },
              { key: "lastContact", get label() { return uiI18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.lastContact.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const crmModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "crm",
  workspaceNav: businessWorkspaceNavigation("crm", t),
  title: t("crm.builtIn.moduleDashboardConfigs.crmModuleConfig.crm.title"),
  description: t("crm.builtIn.moduleDashboardConfigs.crmModuleConfig.crm.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("crm.builtIn.moduleDashboardConfigs.crmModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: crmDashboard.sections,
    },
    {
      id: "leads",
      label: t("crm.leads.title"),
      type: "entity",
      entityConfig: leadsTableConfig(t),
      createForm: newLeadForm(t),
      createLabel: t("crm.forms.newLead.title"),
      createAction: "createLead",
      createPermission: { resource: "lead", action: "create" },
    },
    {
      id: "opportunities",
      label: t("crm.opportunities.title"),
      type: "entity",
      entityConfig: opportunitiesTableConfig(t),
      createForm: newOpportunityForm(t),
      createLabel: t("crm.builtIn.moduleDashboardConfigs.crmModuleConfig.opportunities.createLabel"),
      createAction: "createOpportunity",
      createPermission: { resource: "opportunity", action: "create" },
    },
    {
      id: "opportunity-lines",
      label: t("crm.opportunityLines.tabLabel"),
      type: "entity",
      entityConfig: opportunityLinesTableConfig(t),
    },
    {
      id: "contacts",
      label: t("crm.contacts.title"),
      type: "entity",
      entityConfig: contactsTableConfig(t, {
        formatContactDisplayName: contactPrimaryLabel,
      }),
      createForm: newContactForm(t),
      createLabel: t("crm.forms.newContact.title"),
      createAction: "createContact",
      createPermission: { resource: "contact", action: "create" },
    },
    {
      id: "activities",
      label: t("crm.activities.title"),
      type: "entity",
      entityConfig: activitiesTableConfig(t),
      createForm: newActivityForm(t),
      createLabel: t("crm.builtIn.moduleDashboardConfigs.crmModuleConfig.activities.createLabel"),
      createAction: "createActivity",
    },
  ],
})

// ─── Inventory ────────────────────────────────────────────────────────────────

export const inventoryDashboard: DashboardConfig = {
  id: "inventory",
  get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.inventory.title") },
  get description() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.inventory.description") },
  sections: [
    {
      id: "inv-quick-actions-section",
      widgets: [
        {
          id: "inv-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_product", get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.createProduct.label") }, icon: "package", color: "blue" },
              { id: "create_transfer", get label() { return uiI18n.t("inventory.forms.newTransfer.title") }, icon: "upload", color: "green" },
              { id: "create_adjustment", get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.createAdjustment.label") }, icon: "refresh", color: "orange" },
              { id: "view_warehouses", get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.viewWarehouses.label") }, icon: "settings", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "inv-kpis",
      widgets: [
        {
          id: "inv-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("inventory.dashboard.totalSKUs") }, value: "—", icon: "Package" },
              { get label() { return uiI18n.t("inventory.dashboard.stockValue") }, value: "—", icon: "DollarSign" },
              { get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invStatCards.label") }, value: "—", icon: "AlertTriangle" },
              { get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invStatCards.labelinventoryTurnover") }, value: "—", icon: "RefreshCw" },
            ],
          },
        },
      ],
    },
    {
      id: "inv-breakdown",
      get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invBreakdown.title") },
      widgets: [
        {
          id: "inv-by-category",
          type: "metrics",
          get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invByCategory.stockPositionsTitle", { defaultValue: "Stock Positions by Category" }) },
          width: "1/2",
          data: { metrics: [] },
        },
        {
          id: "inv-movements",
          type: "bar-chart",
          title: "Completed Transfers by Direction",
          width: "1/2",
          data: {
            categoryKey: "period",
            series: [
              { name: "In", get label() { return uiI18n.t("inventory.dashboard.series.in") }, color: "#22c55e" },
              { name: "Out", get label() { return uiI18n.t("inventory.dashboard.series.out") }, color: "#ef4444" },
              { name: "Internal", color: "#6366f1" },
            ],
            stacked: false,
            values: [],
          },
        },
        {
          id: "inventory-stock-turnover",
          type: "bar-chart",
          get title() { return uiI18n.t("inventory.dashboard.stockTurnover") },
          width: "1/2",
          data: {
            categoryKey: "product",
            series: [{ name: "Moves", get label() { return uiI18n.t("inventory.dashboard.series.moves") }, color: "#6366f1" }],
            values: [],
          },
        },
      ],
    },
    {
      id: "inv-alerts",
      get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invAlerts.title") },
      widgets: [
        {
          id: "inv-low-stock-table",
          type: "table",
          get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.invLowStockTable.title") },
          width: "full",
          data: {
            columns: [
              { key: "sku", get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.sku.label") } },
              { key: "name", label: "Product" },
              { key: "location", label: "Location" },
              { key: "qty", label: "Available Quantity", align: "right" },
              { key: "reorder", get label() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.reorder.label") }, align: "right" },
              { key: "status", label: "Status" },
            ],
            rows: [],
          },
        },
      ],
    },
    {
      id: "inventory-exception-queues",
      get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.inventoryExceptionQueues.title") },
      widgets: [
        {
          id: "inventory-exception-queue-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("inventory.builtIn.moduleDashboardConfigs.inventoryDashboard.inventoryExceptionQueueCards.title") },
          width: "full",
          data: {
            stats: [
              {
                get label() { return uiI18n.t("inventory.inventoryClient.shortATP") },
                value: "—",
                icon: "AlertTriangle",
                testId: "inventory-queue-short-atp",
              },
              {
                get label() { return uiI18n.t("inventory.inventoryClient.expiredLots") },
                value: "—",
                icon: "AlertCircle",
                testId: "inventory-queue-expired-lots",
              },
              {
                get label() { return uiI18n.t("inventory.inventoryClient.openQCFails") },
                value: "—",
                icon: "ShieldAlert",
                testId: "inventory-queue-open-qc",
              },
            ],
          },
        },
      ],
    },
  ],
}

// ─── Purchasing ───────────────────────────────────────────────────────────────

export const inventoryModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "inventory",
  title: t("inventory.builtIn.moduleDashboardConfigs.inventoryModuleConfig.inventory.title"),
  description: t("inventory.builtIn.moduleDashboardConfigs.inventoryModuleConfig.inventory.description"),
  defaultTab: "dashboard",
  workspaceNav: {
    label: t("modules.workspaces.label"),
    overflowLabel: t("modules.workspaces.more"),
    workspaces: [
      {
        id: "overview",
        label: t("modules.workspaces.overview"),
        tabIds: ["dashboard", "ops"],
      },
      {
        id: "stock",
        label: t("modules.tabGroups.stock"),
        tabIds: [
          "stock",
          "lots",
          "serials",
          "valuations",
          "products",
          "product-categories",
        ],
      },
      {
        id: "movements",
        label: t("modules.tabGroups.movements"),
        tabIds: [
          "transfers",
          "stock-moves",
          "adjustments",
          "picking-waves",
          "stock-packages",
          "warehouse-tasks",
          "replenishment",
        ],
      },
    ],
    overflow: [
      {
        id: "quality",
        label: t("modules.tabGroups.quality"),
        tabIds: [
          "quality",
          "quality-alerts",
          "cycle-counts",
          "cycle-wizard",
          "traceability-records",
          "traceability-reports",
        ],
      },
      {
        id: "warehouse",
        label: t("modules.tabGroups.warehouse"),
        tabIds: [
          "warehouses",
          "locations",
          "location-tree",
          "3d-view",
          "routes",
          "rules",
        ],
      },
      {
        id: "setup",
        label: t("modules.tabGroups.setup"),
        tabIds: ["barcode-rules", "barcode-nomenclatures", "adjustment-reasons"],
      },
    ],
  },
  tabs: [
    {
      id: "dashboard",
      label: t("inventory.builtIn.moduleDashboardConfigs.inventoryModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: inventoryDashboard.sections,
    },
    {
      id: "ops",
      label: t("inventory.tabs.ops", { defaultValue: "Ops" }),
      type: "custom" as const,
    },
    {
      id: "products",
      label: t("inventory.products.title"),
      type: "entity",
      entityConfig: productsTableConfig(t, {
        formatProductDisplayName: inventoryProductPrimaryLabel,
      }),
      createForm: newProductForm(t),
      createLabel: t("inventory.forms.newProduct.title"),
      createAction: "createProduct",
      createPermission: { resource: "product", action: "create" },
    },
    {
      id: "product-categories",
      label: t("inventory.tabs.productCategories"),
      type: "entity",
      entityConfig: productCategoriesTableConfig(t),
      createForm: newProductCategoryForm(t),
      createLabel: t("inventory.forms.newProductCategory.title"),
      createAction: "createProductCategory",
    },
    {
      id: "stock",
      label: t("inventory.stockOnHand.title"),
      type: "entity",
      entityConfig: stockQuantsTableConfig(t),
      createForm: newStockQuantForm(t),
      createLabel: t("inventory.forms.newStockQuant.createLabel"),
      createAction: "createStockQuant",
    },
    {
      id: "transfers",
      label: t("inventory.transfers.title"),
      type: "entity",
      entityConfig: transfersTableConfig(t),
      createForm: newTransferForm(t),
      createLabel: t("inventory.forms.newTransfer.title"),
      createAction: "createStockPicking",
      createPermission: { resource: "stock_picking", action: "create" },
    },
    {
      id: "stock-moves",
      label: t("inventory.stockMoves.title"),
      type: "entity",
      entityConfig: stockMovesTableConfig(t),
    },
    {
      id: "warehouses",
      label: t("inventory.warehouses.title"),
      type: "entity",
      entityConfig: warehousesTableConfig(t),
      createForm: newWarehouseForm(t),
      createLabel: t("inventory.forms.newWarehouse.title"),
      createAction: "createWarehouse",
    },
    {
      id: "adjustments",
      label: t("inventory.builtIn.moduleDashboardConfigs.inventoryModuleConfig.adjustments.label"),
      type: "entity",
      entityConfig: inventoryAdjustmentsTableConfig(t),
      createForm: newInventoryAdjustmentForm(t),
      createLabel: t("inventory.builtIn.moduleDashboardConfigs.inventoryModuleConfig.adjustments.createLabel"),
      createAction: "createInventoryAdjustment",
    },
    {
      id: "locations",
      label: t("inventory.stockLocations.title"),
      type: "entity",
      entityConfig: stockLocationsTableConfig(t),
      createForm: newStockLocationForm(t),
      createLabel: t("inventory.forms.newStockLocation.title"),
      createAction: "createStockLocation",
    },
    {
      id: "lots",
      label: t("inventory.productionLots.title"),
      type: "entity",
      entityConfig: productionLotsTableConfig(t),
    },
    {
      id: "serials",
      label: t("inventory.productionSerials.tabLabel"),
      type: "entity",
      entityConfig: stockProductionSerialsTableConfig(t),
    },
    {
      id: "quality",
      label: t("inventory.qualityChecks.title"),
      type: "entity",
      entityConfig: qualityChecksTableConfig(t),
    },
    {
      id: "cycle-counts",
      label: t("inventory.cycleCounts.title"),
      type: "entity",
      entityConfig: cycleCountsTableConfig(t),
    },
    {
      id: "picking-waves",
      label: t("inventory.pickingWaves.title"),
      type: "entity",
      entityConfig: pickingWavesTableConfig(t),
    },
    {
      id: "stock-packages",
      label: t("inventory.stockPackages.title", { defaultValue: "Packages" }),
      type: "entity",
      entityConfig: stockPackagesTableConfig(t),
    },
    {
      id: "warehouse-tasks",
      label: t("inventory.warehouseTasks.title"),
      type: "entity",
      entityConfig: warehouseTasksTableConfig(t),
    },
    {
      id: "routes",
      label: t("inventory.stockRoutes.title"),
      type: "entity",
      entityConfig: stockRoutesTableConfig(t),
    },
    {
      id: "rules",
      label: t("inventory.stockRules.title"),
      type: "entity",
      entityConfig: stockRulesTableConfig(t),
    },
    {
      id: "valuations",
      label: t("inventory.inventoryValuations.title"),
      type: "entity",
      entityConfig: inventoryValuationsTableConfig(t),
    },
    {
      id: "replenishment",
      label: t("inventory.replenishmentRules.title"),
      type: "entity",
      entityConfig: replenishmentRulesTableConfig(t),
    },
    {
      id: "barcode-rules",
      label: t("inventory.tabs.barcodeRules"),
      type: "entity",
      entityConfig: barcodeRulesTableConfig(t),
      createForm: newBarcodeRuleForm(t),
      createLabel: t("inventory.forms.newBarcodeRule.title"),
      createAction: "createBarcodeRule",
    },
    {
      id: "barcode-nomenclatures",
      label: t("inventory.tabs.barcodeNomenclatures"),
      type: "entity",
      entityConfig: barcodeNomenclaturesTableConfig(t),
    },
    {
      id: "adjustment-reasons",
      label: t("inventory.tabs.adjustmentReasons"),
      type: "entity",
      entityConfig: adjustmentReasonsTableConfig(t),
      createForm: newAdjustmentReasonForm(t),
      createLabel: t("inventory.forms.newAdjustmentReason.submitLabel"),
      createAction: "createAdjustmentReason",
    },
    {
      id: "traceability-records",
      label: t("inventory.tabs.traceabilityRecords"),
      type: "entity",
      entityConfig: traceabilityRecordsTableConfig(t),
      createForm: newTraceabilityRecordForm(t),
      createLabel: t("inventory.forms.newTraceabilityRecord.submitLabel"),
      createAction: "createTraceabilityRecord",
    },
    {
      id: "traceability-reports",
      label: t("inventory.tabs.traceabilityReports"),
      type: "entity",
      entityConfig: traceabilityReportsTableConfig(t),
      createForm: newTraceabilityReportForm(t),
      createLabel: t("inventory.forms.newTraceabilityReport.submitLabel"),
      createAction: "createTraceabilityReport",
    },
  ],
})

export const purchasingDashboard: DashboardConfig = {
  id: "purchasing",
  get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purchasing.title") },
  get description() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purchasing.description") },
  sections: [
    {
      id: "pur-quick-actions-section",
      widgets: [
        {
          id: "pur-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_purchase_order", get label() { return uiI18n.t("purchasing.forms.newPurchaseOrder.title") }, icon: "file", color: "blue" },
              { id: "create_requisition", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.createRequisition.label") }, icon: "plus", color: "orange" },
              { id: "receive_goods", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.receiveGoods.label") }, icon: "download", color: "green" },
              { id: "view_vendors", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.viewVendors.label") }, icon: "users", color: "teal" },
              {
                id: "create_purchase_blanket_order",
                get label() { return uiI18n.t("purchasing.blanket.fallback.order") },
                icon: "file",
                color: "purple",
              },
              {
                id: "create_purchase_contract",
                get label() { return uiI18n.t("purchasing.configuration.kinds.contract") },
                icon: "file",
                color: "teal",
              },
              {
                id: "create_purchasing_integration_intent",
                get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.createPurchasingIntegrationIntent.label") },
                icon: "settings",
                color: "green",
              },
            ],
          },
        },
      ],
    },
    {
      id: "pur-kpis",
      widgets: [
        {
          id: "pur-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("purchasing.dashboard.openPOs") }, value: "—", icon: "FileText" },
              { get label() { return uiI18n.t("purchasing.dashboard.spendMTD") }, value: "—", icon: "DollarSign" },
              { get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purStatCards.label") }, value: "—", icon: "Building" },
              { get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purStatCards.labelavgLeadTime") }, value: "—", icon: "Clock" },
            ],
          },
        },
      ],
    },
    {
      id: "pur-vendors",
      get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purVendors.title") },
      widgets: [
        {
          id: "pur-by-vendor",
          type: "bar-chart",
          get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purByVendor.title") },
          width: "2/3",
          data: {
            categoryKey: "vendor",
            layout: "horizontal",
            series: [{ name: "Spend", get label() { return uiI18n.t("purchasing.dashboard.series.spend") }, color: "#6366f1" }],
            values: [],
          },
        },
        {
          id: "pur-on-time",
          type: "metrics",
          get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purOnTime.title") },
          width: "1/3",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "pur-pending",
      get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purPending.title") },
      widgets: [
        {
          id: "pur-po-table",
          type: "table",
          get title() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.purPoTable.title") },
          width: "full",
          data: {
            columns: [
              { key: "po", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.po.label") } },
              { key: "vendor", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.vendor.label") } },
              { key: "amount", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.amount.label") }, align: "right" },
              { key: "ordered", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.ordered.label") } },
              { key: "expected", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.expected.label") } },
              { key: "status", get label() { return uiI18n.t("purchasing.builtIn.moduleDashboardConfigs.purchasingDashboard.status.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const purchasingModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "purchasing",
  workBoard: { scope: "purchasing", sources: ["workflow", "activities"], label: t("workBoard.kanban") },
  workspaceNav: businessWorkspaceNavigation("purchasing", t),
  title: t("purchasing.builtIn.moduleDashboardConfigs.purchasingModuleConfig.purchasing.title"),
  description: t("purchasing.builtIn.moduleDashboardConfigs.purchasingModuleConfig.purchasing.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("purchasing.builtIn.moduleDashboardConfigs.purchasingModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: purchasingDashboard.sections,
    },
    {
      id: "orders",
      label: t("purchasing.purchaseOrders.title"),
      type: "entity",
      entityConfig: purchaseOrdersTableConfig(t),
      createForm: newPurchaseOrderForm(t),
      createLabel: t("purchasing.builtIn.moduleDashboardConfigs.purchasingModuleConfig.orders.createLabel"),
      createAction: "createPurchaseOrder",
      createPermission: { resource: "purchase_order", action: "create" },
    },
    {
      id: "lines",
      label: t("purchasing.orderLines.title"),
      type: "entity",
      entityConfig: purchaseOrderLinesTableConfig(t),
    },
    {
      id: "requisitions",
      label: t("purchasing.purchaseAgreements.title"),
      type: "entity",
      entityConfig: purchaseRequisitionsTableConfig(t),
      createForm: newPurchaseRequisitionForm(t),
      createLabel: t("purchasing.builtIn.moduleDashboardConfigs.purchasingModuleConfig.requisitions.createLabel"),
      createAction: "createPurchaseRequisition",
    },
    {
      id: "vendors",
      label: t("purchasing.vendors.title"),
      type: "entity",
      entityConfig: vendorsTableConfig(t),
    },
    {
      id: "partner-banks",
      label: t("purchasing.tabs.partnerBanks"),
      type: "entity",
      entityConfig: partnerBanksTableConfig(t),
      createForm: newPartnerBankForm(t),
      createLabel: t("purchasing.tabs.createPartnerBank"),
      createAction: "createPartnerBank",
    },
  ],
})

// ─── HR ───────────────────────────────────────────────────────────────────────

export const hrDashboard: DashboardConfig = {
  id: "hr",
  get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hr.title") },
  get description() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hr.description") },
  sections: [
    {
      id: "hr-quick-actions-section",
      widgets: [
        {
          id: "hr-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_employee", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.createEmployee.label") }, icon: "users", color: "blue" },
              { id: "create_leave", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.createLeave.label") }, icon: "plus", color: "green" },
              { id: "create_contract", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.createContract.label") }, icon: "file", color: "orange" },
              { id: "create_payslip", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.createPayslip.label") }, icon: "download", color: "purple" },
            ],
          },
        },
      ],
    },
    {
      id: "hr-kpis",
      widgets: [
        {
          id: "hr-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("hr.dashboard.totalHeadcount") }, value: "—", icon: "Users" },
              { get label() { return uiI18n.t("hr.dashboard.openPositions") }, value: "—", icon: "UserPlus" },
              { get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrStatCards.label") }, value: "—", icon: "UserMinus" },
              { get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrStatCards.labelsatisfactionScore") }, value: "—", icon: "Star" },
            ],
          },
        },
      ],
    },
    {
      id: "hr-workforce",
      get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrWorkforce.title") },
      widgets: [
        {
          id: "hr-by-department",
          type: "bar-chart",
          get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrByDepartment.title") },
          width: "1/2",
          data: {
            categoryKey: "dept",
            series: [{ name: "Employees", get label() { return uiI18n.t("hr.dashboard.series.employees") }, color: "#6366f1" }],
            values: [],
          },
        },
        {
          id: "hr-leave-usage",
          type: "metrics",
          get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrLeaveUsage.title") },
          width: "1/2",
          data: { metrics: [] },
        },
        {
          id: "hr-headcount-trend",
          type: "line-chart",
          get title() { return uiI18n.t("hr.dashboard.headcountTrend") },
          width: "1/2",
          data: {
            xAxisKey: "month",
            series: [{ name: "Headcount", get label() { return uiI18n.t("hr.dashboard.series.headcount") }, color: "#6366f1" }],
            values: [],
          },
        },
      ],
    },
    {
      id: "hr-hiring",
      get title() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.hrHiring.title") },
      widgets: [
        {
          id: "hr-open-roles",
          type: "table",
          get title() { return uiI18n.t("hr.dashboard.openPositions") },
          width: "full",
          data: {
            columns: [
              { key: "role", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.role.label") } },
              { key: "dept", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.dept.label") } },
              { key: "candidates", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.candidates.label") }, align: "right" },
              { key: "stage", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.stage.label") } },
              { key: "posted", get label() { return uiI18n.t("hr.builtIn.moduleDashboardConfigs.hrDashboard.posted.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const hrModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "hr",
  title: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.hr.title"),
  description: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.hr.description"),
  defaultTab: "dashboard",
  tabGroups: [
    { label: t("modules.tabGroups.people", { defaultValue: "People" }), tabIds: ["employees", "departments", "org-chart", "job-positions", "recruitment", "onboarding-templates", "performance"] },
    { label: t("modules.tabGroups.timeoff", { defaultValue: "Time off" }), tabIds: ["leaves", "leave-allocations", "attendance", "leave-types"] },
    { label: t("modules.tabGroups.pay", { defaultValue: "Pay" }), tabIds: ["contracts", "payslips", "payroll-structures", "salary-rules", "benefits"] },
  ],
  tabs: [
    {
      id: "dashboard",
      label: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: hrDashboard.sections,
    },
    {
      id: "employees",
      label: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.employees.label"),
      type: "entity",
      entityConfig: employeesTableConfig(t),
      createForm: newEmployeeForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.employees.createLabel"),
      createAction: "createEmployee",
      createPermission: { resource: "hr_employee", action: "create" },
    },
    {
      id: "departments",
      label: t("hr.departments.title"),
      type: "entity",
      entityConfig: departmentsTableConfig(t),
    },
    {
      id: "leaves",
      label: t("hr.leaveRequests.title"),
      type: "entity",
      entityConfig: leaveRequestsTableConfig(t),
      createForm: newLeaveRequestForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.leaves.createLabel"),
      createAction: "createLeaveRequest",
    },
    {
      id: "leave-allocations",
      label: t("hr.leaveAllocations.tab", { defaultValue: "Allocations" }),
      type: "entity",
      entityConfig: leaveAllocationsTableConfig(t),
    },
    {
      id: "attendance",
      label: t("hr.attendance.title"),
      type: "entity",
      entityConfig: attendanceTableConfig(t),
      createForm: newAttendancePunchForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.attendance.createLabel"),
      createAction: "createAttendancePunch",
    },
    {
      id: "contracts",
      label: t("hr.contracts.title"),
      type: "entity",
      entityConfig: contractsTableConfig(t),
      createForm: newContractForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.contracts.createLabel"),
      createAction: "createContract",
    },
    {
      id: "payslips",
      label: t("hr.payslips.title"),
      type: "entity",
      entityConfig: payslipsTableConfig(t),
      createForm: newPayslipForm(t),
      createLabel: t("hr.forms.newPayslip.title"),
      createAction: "createPayslip",
    },
    {
      id: "job-positions",
      label: t("hr.jobPositions.title"),
      type: "entity",
      entityConfig: jobPositionsTableConfig(t),
      createForm: newJobPositionForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.jobPositions.createLabel"),
      createAction: "createJobPosition",
    },
    {
      id: "recruitment",
      label: t("hr.hrClient.recruitment"),
      type: "entity",
      entityConfig: jobPositionsTableConfig(t),
      createForm: newJobPositionForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.recruitment.createLabel"),
      createAction: "createJobPosition",
    },
    {
      id: "leave-types",
      label: t("hr.leaveTypes.title"),
      type: "entity",
      entityConfig: leaveTypesTableConfig(t),
      createForm: newLeaveTypeForm(t),
      createLabel: t("hr.forms.newLeaveType.title"),
      createAction: "createLeaveType",
    },
    {
      id: "payroll-structures",
      label: t("hr.payrollStructures.title"),
      type: "entity",
      entityConfig: payrollStructuresTableConfig(t),
      createForm: newPayrollStructureForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.payrollStructures.createLabel"),
      createAction: "createPayrollStructure",
    },
    {
      id: "salary-rules",
      label: t("hr.salaryRules.title"),
      type: "entity",
      entityConfig: salaryRulesTableConfig(t),
      createForm: newSalaryRuleForm(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.salaryRules.createLabel"),
      createAction: "createSalaryRule",
    },
    {
      id: "onboarding-templates",
      label: t("hr.hrClient.onboarding"),
      type: "entity",
      entityConfig: onboardingTemplatesTableConfig(t),
      createLabel: t("hr.builtIn.moduleDashboardConfigs.hrModuleConfig.onboardingTemplates.createLabel"),
      createAction: "createOnboardingTemplate",
    },
  ],
})

// ─── Manufacturing ────────────────────────────────────────────────────────────

export const manufacturingDashboard: DashboardConfig = {
  id: "manufacturing",
  get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.manufacturing.title") },
  get description() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.manufacturing.description") },
  sections: [
    {
      id: "mfg-quick-actions-section",
      widgets: [
        {
          id: "mfg-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_mo", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.createMo.label") }, icon: "settings", color: "blue" },
              { id: "create_bom", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.createBom.label") }, icon: "file", color: "green" },
              { id: "create_workcenter", get label() { return uiI18n.t("manufacturing.forms.newWorkcenter.title") }, icon: "trending", color: "purple" },
              { id: "schedule_production", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.scheduleProduction.label") }, icon: "refresh", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "mfg-kpis",
      widgets: [
        {
          id: "mfg-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("manufacturing.dashboard.activeOrders") }, value: "—", icon: "Factory" },
              { get label() { return uiI18n.t("manufacturing.dashboard.onTimeRate") }, value: "—", icon: "CheckCircle" },
              { get label() { return uiI18n.t("manufacturing.dashboard.oeeEfficiency") }, value: "—", icon: "Settings" },
              { get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgStatCards.label") }, value: "—", icon: "Trash2" },
            ],
          },
        },
      ],
    },
    {
      id: "mfg-output",
      get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgOutput.title") },
      widgets: [
        {
          id: "mfg-output-trend",
          type: "area-chart",
          get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgOutputTrend.title") },
          width: "2/3",
          data: {
            xAxisKey: "week",
            series: [
              { name: "Planned", get label() { return uiI18n.t("manufacturing.dashboard.series.planned") }, color: "#94a3b8" },
              { name: "Actual", get label() { return uiI18n.t("manufacturing.dashboard.series.actual") }, color: "#6366f1" },
            ],
            values: [],
          },
        },
        {
          id: "mfg-work-centers",
          type: "metrics",
          get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgWorkCenters.title") },
          width: "1/3",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "mfg-orders",
      get title() { return uiI18n.t("manufacturing.dashboard.activeOrders") },
      widgets: [
        {
          id: "mfg-orders-table",
          type: "table",
          get title() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.mfgOrdersTable.title") },
          width: "full",
          data: {
            columns: [
              { key: "ref", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.ref.label") } },
              { key: "product", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.product.label") } },
              { key: "qty", get label() { return uiI18n.t("manufacturing.manufacturingOrders.columns.productQty") }, align: "right" },
              { key: "progress", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.progress.label") }, align: "right" },
              { key: "due", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.due.label") } },
              { key: "status", get label() { return uiI18n.t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingDashboard.status.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const manufacturingModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "manufacturing",
  title: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.manufacturing.title"),
  description: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.manufacturing.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: manufacturingDashboard.sections,
    },
    {
      id: "orders",
      label: t("manufacturing.manufacturingOrders.title"),
      type: "entity",
      entityConfig: manufacturingOrdersTableConfig(t),
      createForm: newManufacturingOrderForm(t),
      createLabel: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.orders.createLabel"),
      createAction: "createManufacturingOrder",
      createPermission: { resource: "mrp_production", action: "create" },
    },
    {
      id: "boms",
      label: t("manufacturing.billsOfMaterials.title"),
      type: "entity",
      entityConfig: bomsTableConfig(t),
      createForm: newBomForm(t),
      createLabel: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.boms.createLabel"),
      createAction: "createBom",
    },
    {
      id: "bom-lines",
      label: t("manufacturing.bomLines.tabLabel"),
      type: "entity",
      entityConfig: bomLinesTableConfig(t),
    },
    {
      id: "bom-byproducts",
      label: t("manufacturing.builtIn.manufacturingEntityConfigs.bomByproductsTableConfig.bomByproductsTable.title"),
      type: "entity",
      entityConfig: bomByproductsTableConfig(t),
    },
    {
      id: "workorders",
      label: t("manufacturing.workOrders.title"),
      type: "entity",
      entityConfig: workordersTableConfig(t),
    },
    {
      id: "workcenters",
      label: t("manufacturing.workCenters.title"),
      type: "entity",
      entityConfig: workcentersTableConfig(t),
      createForm: newWorkcenterForm(t),
      createLabel: t("manufacturing.forms.newWorkcenter.title"),
      createAction: "createWorkcenter",
    },
    {
      id: "routing-operations",
      label: t("manufacturing.routingOperations.tabLabel"),
      type: "entity",
      entityConfig: routingOperationsTableConfig(t),
    },
    {
      id: "quality",
      label: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.quality.label"),
      type: "entity",
      entityConfig: qualityChecksTableConfig(t),
    },
    {
      id: "cost-settings",
      label: t("manufacturing.builtIn.moduleDashboardConfigs.manufacturingModuleConfig.costSettings.label"),
      type: "custom",
    },
  ],
})

// ─── Projects ─────────────────────────────────────────────────────────────────

export const projectsDashboard: DashboardConfig = {
  id: "projects",
  get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projects.title") },
  get description() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projects.description") },
  sections: [
    {
      id: "proj-quick-actions-section",
      widgets: [
        {
          id: "proj-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projQuickActions.title") },
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_project", get label() { return uiI18n.t("projects.forms.newProject.title") }, icon: "file", color: "blue" },
              { id: "create_task", get label() { return uiI18n.t("projects.forms.newTask.title") }, icon: "plus", color: "green" },
              { id: "log_timesheet", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.logTimesheet.label") }, icon: "refresh", color: "orange" },
              { id: "start_timer", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.startTimer.label") }, icon: "trending", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "proj-kpis",
      widgets: [
        {
          id: "proj-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("projects.dashboard.activeProjects") }, value: "—", icon: "FolderKanban" },
              { get label() { return uiI18n.t("projects.projectsClient.toValidate") }, value: "—", icon: "CheckSquare" },
              { get label() { return uiI18n.t("projects.projectsClient.unbilledHours") }, value: "—", icon: "AlertCircle" },
              { get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projStatCards.label") }, value: "—", icon: "Clock" },
            ],
          },
        },
      ],
    },
    {
      id: "proj-progress",
      get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projProgress.title") },
      widgets: [
        {
          id: "proj-progress-bars",
          type: "metrics",
          get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projProgressBars.title") },
          width: "1/2",
          data: { metrics: [] },
        },
        {
          id: "proj-budget-health",
          type: "bar-chart",
          get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projBudgetHealth.title") },
          width: "1/2",
          data: {
            categoryKey: "project",
            series: [
              { name: "Budget", get label() { return uiI18n.t("projects.dashboard.series.budget") }, color: "#94a3b8" },
              { name: "Spent", get label() { return uiI18n.t("projects.dashboard.series.spent") }, color: "#6366f1" },
            ],
            values: [],
          },
        },
      ],
    },
    {
      id: "proj-milestones",
      get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projMilestones.title") },
      widgets: [
        {
          id: "proj-milestones-table",
          type: "table",
          get title() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.projMilestonesTable.title") },
          width: "full",
          data: {
            columns: [
              { key: "milestone", get label() { return uiI18n.t("projects.builtIn.projectsFormConfigs.newTaskForm.milestoneId.label") } },
              { key: "project", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.project.label") } },
              { key: "owner", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.owner.label") } },
              { key: "due", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.due.label") } },
              { key: "status", get label() { return uiI18n.t("projects.builtIn.moduleDashboardConfigs.projectsDashboard.status.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const projectsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "projects",
  title: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.projects.title"),
  description: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.projects.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: projectsDashboard.sections,
    },
    {
      id: "projects",
      label: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.projects.label"),
      type: "entity",
      entityConfig: projectsTableConfig(t),
      createForm: newProjectForm(t),
      createLabel: t("projects.forms.newProject.title"),
      createAction: "createProject",
      createPermission: { resource: "project_project", action: "create" },
    },
    {
      id: "tasks",
      label: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.tasks.label"),
      type: "entity",
      entityConfig: tasksTableConfig(t),
      createForm: newTaskForm(t),
      createLabel: t("projects.forms.newTask.title"),
      createAction: "createTask",
    },
    {
      id: "timesheets",
      label: t("projects.timesheets.title"),
      type: "entity",
      entityConfig: timesheetsTableConfig(t),
    },
    {
      id: "rate-cards",
      label: t("projects.builtIn.projectsEntityConfigs.rateCardsTableConfig.rateCardsTable.title"),
      type: "entity",
      entityConfig: rateCardsTableConfig(t),
      createForm: newProjectRateCardForm(t),
      createLabel: t("projects.builtIn.projectsFormConfigs.newProjectRateCardForm.newProjectRateCard.title"),
      createAction: "createRateCard",
    },
    {
      id: "resources",
      label: t("projects.builtIn.moduleDashboardConfigs.projectsModuleConfig.resources.label"),
      type: "entity",
      entityConfig: employeesTableConfig(t),
    },
  ],
})

// Custom tabs (gantt, resource allocation) are injected in projects-client.tsx

// ─── IoT ──────────────────────────────────────────────────────────────────────

export const iotDashboard: DashboardConfig = {
  id: "iot",
  get title() { return uiI18n.t("iot.title") },
  get description() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iot.description") },
  sections: [
    {
      id: "iot-quick-actions-section",
      widgets: [
        {
          id: "iot-quick-actions",
          type: "quick-actions",
          get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotQuickActions.title") },
          width: "full",
          data: {
            columns: 3,
            actions: [
              {
                id: "generate_pairing_token",
                get label() { return uiI18n.t("iot.hubs.generatePairing") },
                icon: "refresh",
                color: "blue",
              },
              { id: "register_hub", get label() { return uiI18n.t("iot.forms.newHub.title") }, icon: "plus", color: "green" },
              { id: "register_device", get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.registerDevice.label") }, icon: "package", color: "purple" },
              { id: "sync_devices_dev", get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.syncDevicesDev.label") }, icon: "template", color: "teal" },
            ],
          },
        },
      ],
    },
    {
      id: "iot-kpis",
      widgets: [
        {
          id: "iot-stat-cards",
          type: "stat-cards",
          get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotStatCards.title") },
          width: "full",
          data: {
            stats: [
              { get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotStatCards.label") }, value: "0", icon: "Cpu" },
              { get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotStatCards.labelhubs") }, value: "0", icon: "Wifi" },
              { get label() { return uiI18n.t("iot.dashboard.stats.pendingActions") }, value: "0", icon: "Bell" },
              { get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotStatCards.labelpairingTokensUnused") }, value: "0", icon: "Activity" },
            ],
          },
        },
      ],
    },
    {
      id: "iot-activity",
      get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotActivity.title") },
      widgets: [
        {
          id: "iot-events-trend",
          type: "area-chart",
          get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotEventsTrend.title") },
          width: "2/3",
          data: {
            xAxisKey: "time",
            series: [
              { name: "Events", get label() { return uiI18n.t("iot.dashboard.series.events") }, color: "#6366f1" },
              { name: "Alerts", get label() { return uiI18n.t("iot.dashboard.series.alerts") }, color: "#ef4444" },
            ],
            values: [],
          },
        },
        {
          id: "iot-hub-status",
          type: "metrics",
          get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotHubStatus.title") },
          width: "1/3",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "iot-alerts",
      get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotAlerts.title") },
      widgets: [
        {
          id: "iot-alerts-table",
          type: "table",
          get title() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.iotAlertsTable.title") },
          width: "full",
          data: {
            columns: [
              { key: "device", get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.device.label") } },
              { key: "hub", get label() { return uiI18n.t("iot.entities.devices.hub") } },
              { key: "type", get label() { return uiI18n.t("iot.table.type") } },
              { key: "message", get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.message.label") } },
              { key: "time", get label() { return uiI18n.t("iot.builtIn.moduleDashboardConfigs.iotDashboard.time.label") } },
              { key: "severity", get label() { return uiI18n.t("iot.builtIn.iotEntityConfigs.iotAlertsTableConfig.severity.label") } },
            ],
            rows: [],
          },
        },
      ],
    },
  ],
}

export const iotModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "iot",
  title: t("iot.title"),
  description: t("iot.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("iot.tabs.dashboard"),
      type: "dashboard",
      sections: iotDashboard.sections,
    },
    {
      id: "iot-pairing-tokens",
      label: t("iot.tabs.pairing"),
      type: "entity",
      entityConfig: iotPairingTokensTableConfig(t),
    },
    {
      id: "iot-hubs",
      label: t("iot.tabs.hubs"),
      type: "entity",
      entityConfig: iotHubsTableConfig(t),
      createForm: newIotHubForm(t),
      createLabel: t("iot.hubs.registerManual"),
      createAction: "registerIotHub",
    },
    {
      id: "iot-devices",
      label: t("iot.tabs.devices"),
      type: "entity",
      entityConfig: iotDevicesTableConfig(t),
      createForm: newIotDeviceForm(t),
      createLabel: t("iot.devices.register"),
      createAction: "registerIotDevice",
    },
    {
      id: "iot-actions",
      label: t("iot.tabs.actions"),
      type: "entity",
      entityConfig: iotActionsTableConfig(t),
    },
    {
      id: "iot-alerts",
      label: t("iot.builtIn.moduleDashboardConfigs.iotModuleConfig.iotAlerts.label"),
      type: "entity",
      entityConfig: iotAlertsTableConfig(t),
    },
    {
      id: "iot-telemetry",
      label: t("iot.tabs.telemetry"),
      type: "entity",
      entityConfig: iotTelemetryTableConfig(t),
    },
    {
      id: "iot-thresholds",
      label: t("iot.builtIn.moduleDashboardConfigs.iotModuleConfig.iotThresholds.label"),
      type: "entity",
      entityConfig: iotThresholdsTableConfig(t),
    },
  ],
})

// ─── Documents ────────────────────────────────────────────────────────────────

export const documentsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "documents",
  workspaceNav: businessWorkspaceNavigation("documents", t),
  title: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.documents.title"),
  description: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.documents.description"),
  defaultTab: "documents",
  tabs: [
    {
      id: "dashboard",
      label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "docs-quick-actions-section",
          widgets: [
            {
              id: "docs-quick-actions",
              type: "quick-actions",
              title: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.docsQuickActions.title"),
              width: "full",
              data: {
                columns: 2,
                actions: [
                  { id: "upload_document", label: t("documents.forms.newDocument.title"), icon: "upload", color: "blue" },
                  { id: "create_article", label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.createArticle.label"), icon: "plus", color: "green" },
                ],
              },
            },
          ],
        },
        {
          id: "docs-kpis",
          widgets: [
            {
              id: "docs-stat-cards",
              type: "stat-cards",
              title: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.docsStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.docsStatCards.label"), value: "0", icon: "FileText" },
                  { label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.docsStatCards.labelshared"), value: "0", icon: "Share2" },
                  { label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.docsStatCards.labelfavorites"), value: "0", icon: "Star" },
                  { label: t("documents.knowledgeCategories.columns.articleCount"), value: "0", icon: "BookOpen" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "documents",
      label: t("productivity.navigation.files", { defaultValue: "Files" }),
      type: "entity",
      entityConfig: documentsTableConfig(t),
      createForm: newDocumentForm(t),
      createLabel: t("documents.browser.upload"),
      createAction: "uploadDocument",
    },
    {
      id: "knowledge-base",
      label: t("documents.knowledgeBase.title"),
      type: "entity",
      entityConfig: knowledgeArticlesTableConfig(t),
      createForm: newKnowledgeArticleForm(t),
      createLabel: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.knowledgeBase.createLabel"),
      createAction: "createArticle",
    },
    {
      id: "knowledge-categories",
      label: t("documents.tabs.categories"),
      type: "entity",
      entityConfig: knowledgeCategoriesTableConfig(t),
      createForm: newKnowledgeCategoryForm(t),
      createLabel: t("documents.tabs.newCategory"),
      createAction: "createKnowledgeCategory",
    },
    {
      id: "document-folders",
      label: t("documents.tabs.folders"),
      type: "entity",
      entityConfig: documentFoldersTableConfig(t),
      createForm: newDocumentFolderForm(t),
      createLabel: t("documents.tabs.newFolder"),
      createAction: "createDocumentFolder",
    },
    {
      id: "documents-recycle-bin",
      label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.documentsRecycleBin.label"),
      type: "entity",
      entityConfig: documentsRecycleBinTableConfig(t),
    },
    {
      id: "document-templates",
      label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.documentTemplates.label"),
      type: "entity",
      entityConfig: documentTemplatesTableConfig(t),
      createForm: newDocumentTemplateForm(t),
      createLabel: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.documentTemplates.createLabel"),
      createAction: "createDocumentTemplate",
    },
    {
      id: "mail-templates",
      label: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.mailTemplates.label"),
      type: "entity",
      entityConfig: mailTemplatesTableConfig(t),
      createForm: newMailTemplateForm(t),
      createLabel: t("documents.builtIn.moduleDashboardConfigs.documentsModuleConfig.mailTemplates.createLabel"),
      createAction: "createMailTemplate",
    },
    {
      id: "document-processing",
      label: t("documents.tabs.processing"),
      type: "entity",
      entityConfig: documentProcessingJobsTableConfig(t),
      createForm: newDocumentProcessingJobForm(t),
      createLabel: t("documents.processing.newJob"),
      createAction: "createDocumentProcessingJob",
    },
    {
      id: "document-insights",
      label: t("documents.tabs.insights"),
      type: "entity",
      entityConfig: documentAiInsightsTableConfig(t),
    },
  ],
})

// ─── Calendar ─────────────────────────────────────────────────────────────────

export const calendarModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "calendar",
  workspaceNav: businessWorkspaceNavigation("calendar", t),
  title: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.calendar.title"),
  description: t("calendar.events.description"),
  defaultTab: "calendar",
  tabs: [
    {
      id: "dashboard",
      label: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        // {
        //   id: "cal-quick-actions-section",
        //   widgets: [
        //     {
        //       id: "cal-quick-actions",
        //       type: "quick-actions",
        //       title: "Quick Actions",
        //       width: "full",
        //       data: {
        //         columns: 3,
        //         actions: [
        //           { id: "new_event", label: "New Event", icon: "plus", color: "blue" },
        //         ],
        //       },
        //     },
        //   ],
        // },
        {
          id: "cal-kpis",
          widgets: [
            {
              id: "cal-stat-cards",
              type: "stat-cards",
              title: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.calStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.calStatCards.label"), value: "0", icon: "Calendar" },
                  { label: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.calStatCards.labelupcoming"), value: "0", icon: "Clock" },
                  { label: t("calendar.events.columns.recurrency"), value: "0", icon: "RefreshCw" },
                  { label: t("calendar.dashboard.totalEvents"), value: "0", icon: "CalendarDays" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "calendar",
      label: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.calendar.label"),
      type: "entity",
      entityConfig: calendarEventsTableConfig(t),
    },
    {
      id: "events",
      label: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.events.label"),
      type: "entity",
      entityConfig: calendarEventsTableConfig(t),
      createForm: newCalendarEventForm(t),
      createLabel: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.events.createLabel"),
      createAction: "createEvent",
    },
    {
      id: "activities",
      label: t("calendar.activitiesTab"),
      type: "entity",
      entityConfig: activitiesTableConfig(t),
      createForm: newActivityForm(t),
      createLabel: t("calendar.builtIn.moduleDashboardConfigs.calendarModuleConfig.activities.createLabel"),
      createAction: "createActivity",
    },
  ],
})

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
              title: t("reports.builtIn.moduleDashboardConfigs.reportsModuleConfig.repPlTrend.title"),
              width: "2/3",
              data: {
                xAxisKey: "month",
                bars: [
                  { key: "revenue", label: t("reports.authoring.income"), color: "hsl(var(--chart-1))" },
                  { key: "expenses", label: t("reports.authoring.expenses"), color: "hsl(var(--chart-3))" },
                ],
                line: { key: "margin", label: t("reports.builtIn.moduleDashboardConfigs.reportsModuleConfig.margin.label"), color: "hsl(var(--chart-2))" },
                lineFormat: { kind: "percent" },
                values: [],
              },
            },
            {
              id: "rep-cash-runway",
              type: "radial-gauge",
              title: t("reports.builtIn.moduleDashboardConfigs.reportsModuleConfig.repCashRunway.title"),
              width: "1/3",
              data: { value: 0, max: 0, label: t("reports.builtIn.moduleDashboardConfigs.reportsModuleConfig.repCashRunway.label"), stats: [] },
            },
            {
              id: "rep-expense-breakdown",
              type: "ranked-bars",
              title: t("reports.builtIn.moduleDashboardConfigs.reportsModuleConfig.repExpenseBreakdown.title"),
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
  title: t("subscriptions.subscriptions.title"),
  description: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subscriptions.description"),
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
      label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "sub-quick-actions-section",
          widgets: [
            {
              id: "sub-quick-actions",
              type: "quick-actions",
              title: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subQuickActions.title"),
              width: "full",
              data: {
                columns: 2,
                actions: [
                  { id: "new_subscription", label: t("subscriptions.forms.newSubscription.title"), icon: "plus", color: "green" },
                  { id: "new_plan", label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.newPlan.label"), icon: "plus", color: "blue" },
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
              title: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subStatCards.label"), value: "0", icon: "RefreshCw" },
                  { label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subStatCards.labeltotalMRR"), value: "$0", icon: "TrendingUp" },
                  { label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subStatCards.labeltrialSubscriptions"), value: "0", icon: "Clock" },
                  { label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subStatCards.labelplansAvailable"), value: "0", icon: "Package" },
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
              title: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subMrrChurn.title"),
              width: "2/3",
              data: {
                xAxisKey: "month",
                bars: [
                  { key: "mrr", label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.mrr.label"), color: "hsl(var(--chart-1))" },
                  { key: "newMrr", label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.newMrr.label"), color: "hsl(var(--chart-2))" },
                ],
                line: { key: "churnRate", label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.churnRate.label"), color: "hsl(var(--destructive))" },
                lineFormat: { kind: "percent" },
                values: [],
              },
            },
            {
              id: "sub-plan-mix",
              type: "share-bar",
              title: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.subPlanMix.title"),
              width: "1/3",
              data: { segments: [], rows: [], emptyLabel: "No active paid subscriptions yet." },
            },
          ],
        },
      ],
    },
    {
      id: "subscriptions",
      label: t("subscriptions.subscriptions.title"),
      type: "entity",
      entityConfig: subscriptionsTableConfig(t),
      createForm: newSubscriptionForm(t),
      createLabel: t("subscriptions.forms.newSubscription.title"),
      createAction: "createSubscription",
      createPermission: { resource: "subscription", action: "create" },
    },
    {
      id: "plans",
      label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.plans.label"),
      type: "entity",
      entityConfig: subscriptionPlansTableConfig(t),
      createForm: newSubscriptionPlanForm(t),
      createLabel: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.plans.createLabel"),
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
      createLabel: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.priceTiers.createLabel"),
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
      label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.deferredSchedules.label"),
      type: "entity",
      entityConfig: deferredRevenueSchedulesTableConfig(t),
      createForm: newDeferredRevenueScheduleForm(t),
      createLabel: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.deferredSchedules.createLabel"),
      createAction: "createDeferredSchedule",
    },
    {
      id: "deferred-lines",
      label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.deferredLines.label"),
      type: "entity",
      entityConfig: deferredRevenueLinesTableConfig(t),
    },
    {
      id: "recognition-rules",
      label: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.recognitionRules.label"),
      type: "entity",
      entityConfig: revenueRecognitionRulesTableConfig(t),
      createForm: newRevenueRecognitionRuleForm(t),
      createLabel: t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.recognitionRules.createLabel"),
      createAction: "createRecognitionRule",
    },
  ],
})

// ─── Expenses ─────────────────────────────────────────────────────────────────

export const expensesModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "expenses",
  workBoard: { scope: "expenses", sources: ["workflow"], label: t("workBoard.kanban") },
  workspaceNav: businessWorkspaceNavigation("expenses", t),
  title: t("expenses.expenses.title"),
  description: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expenses.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "exp-quick-actions-section",
          widgets: [
            {
              id: "exp-quick-actions",
              type: "quick-actions",
              title: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expQuickActions.title"),
              width: "full",
              data: {
                columns: 2,
                actions: [
                  { id: "new_expense", label: t("expenses.forms.newExpense.title"), icon: "plus", color: "orange" },
                  { id: "new_expense_sheet", label: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.newExpenseSheet.label"), icon: "plus", color: "blue" },
                ],
              },
            },
          ],
        },
        {
          id: "exp-kpis",
          widgets: [
            {
              id: "exp-stat-cards",
              type: "stat-cards",
              title: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expStatCards.label"), value: "0", icon: "Receipt" },
                  { label: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expStatCards.labeltotalAmount"), value: "$0", icon: "DollarSign" },
                  { label: t("expenses.expenseReports.title"), value: "0", icon: "FileText" },
                  { label: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expStatCards.labelapprovedReports"), value: "0", icon: "CheckCircle" },
                ],
              },
            },
          ],
        },
        {
          id: "exp-charts",
          widgets: [
            {
              id: "exp-monthly-spend",
              type: "combo-chart",
              title: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expMonthlySpend.title"),
              width: "2/3",
              data: {
                xAxisKey: "month",
                bars: [
                  { key: "outOfPocket", label: t("expenses.forms.newExpense.fields.paymentModeOutOfPocket"), color: "hsl(var(--chart-1))" },
                  { key: "corporateCard", label: t("expenses.forms.newExpense.fields.paymentModeCorporateCard"), color: "hsl(var(--chart-4))" },
                ],
                line: { key: "count", label: t("expenses.expenses.title"), color: "hsl(var(--chart-3))" },
                lineFormat: { kind: "number" },
                stacked: true,
                values: [],
              },
            },
            {
              id: "exp-spend-by-category",
              type: "ranked-bars",
              title: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expSpendByCategory.title"),
              width: "1/3",
              data: { items: [], emptyLabel: "No submitted expenses this month." },
            },
            {
              id: "exp-approval-backlog",
              type: "tabbed-table",
              title: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expApprovalBacklog.title"),
              width: "full",
              data: { tabs: [], columns: [], rows: [] },
            },
          ],
        },
      ],
    },
    {
      id: "expenses",
      label: t("expenses.expenses.title"),
      type: "entity",
      entityConfig: expensesTableConfig(t),
      createForm: newExpenseForm(t),
      createLabel: t("expenses.forms.newExpense.title"),
      createAction: "createExpense",
      createPermission: { resource: "hr_expense", action: "create" },
    },
    {
      id: "expense-sheets",
      label: t("expenses.expenseReports.title"),
      type: "entity",
      entityConfig: expenseSheetsTableConfig(t),
      createForm: newExpenseSheetForm(t),
      createLabel: t("expenses.builtIn.moduleDashboardConfigs.expensesModuleConfig.expenseSheets.createLabel"),
      createAction: "createSheet",
    },
    {
      id: "inbox",
      label: t("expenses.tabs.inbox", { defaultValue: "Inbox" }),
      type: "custom" as const,
    },
  ],
})

// ─── Helpdesk ─────────────────────────────────────────────────────────────────

export const helpdeskModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "helpdesk",
  title: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.helpdesk.title"),
  description: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.helpdesk.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "hd-quick-actions-section",
          widgets: [
            {
              id: "hd-quick-actions",
              type: "quick-actions",
              title: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdQuickActions.title"),
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "new_ticket", label: t("helpdesk.forms.newTicket.title"), icon: "plus", color: "red" },
                  { id: "import_tickets_csv", label: t("helpdesk.actions.importTicketsCsv"), icon: "upload", color: "teal" },
                ],
              },
            },
          ],
        },
        {
          id: "hd-kpis",
          widgets: [
            {
              id: "hd-stat-cards",
              type: "stat-cards",
              title: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdStatCards.label"), value: "0", icon: "HelpCircle" },
                  { label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdStatCards.labelsolvedToday"), value: "0", icon: "CheckCircle" },
                  { label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdStatCards.labelsLABreached"), value: "0", icon: "AlertTriangle" },
                  { label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.hdStatCards.labelurgent"), value: "0", icon: "Zap" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "tickets",
      label: t("helpdesk.builtIn.moduleDashboardConfigs.helpdeskModuleConfig.tickets.label"),
      type: "entity",
      entityConfig: helpdeskTicketsTableConfig(t),
      createForm: newHelpdeskTicketForm(t),
      createLabel: t("helpdesk.forms.newTicket.title"),
      createAction: "createTicket",
      createPermission: { resource: "helpdesk_ticket", action: "create" },
    },
    {
      id: "teams",
      label: t("helpdesk.tabs.teams"),
      type: "entity",
      entityConfig: helpdeskTeamsTableConfig(t),
      createForm: newHelpdeskTeamForm(t),
      createLabel: t("helpdesk.tabs.newTeam"),
      createAction: "createHelpdeskTeam",
    },
    {
      id: "stages",
      label: t("helpdesk.tabs.stages"),
      type: "entity",
      entityConfig: helpdeskStagesTableConfig(t),
      createForm: newHelpdeskStageForm(t),
      createLabel: t("helpdesk.tabs.newStage"),
      createAction: "createHelpdeskStage",
    },
    {
      id: "slas",
      label: t("helpdesk.tabs.slas"),
      type: "entity",
      entityConfig: helpdeskSlasTableConfig(t),
      createForm: newHelpdeskSlaForm(t),
      createLabel: t("helpdesk.tabs.newSla"),
      createAction: "createHelpdeskSla",
    },
  ],
})

// ─── Workflows ────────────────────────────────────────────────────────────────

export const workflowsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "workflows",
  title: t("workflows.workflows.title"),
  description: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.workflows.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "wf-quick-actions-section",
          widgets: [
            {
              id: "wf-quick-actions",
              type: "quick-actions",
              title: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfQuickActions.title"),
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "new_workflow", label: t("workflows.forms.newWorkflow.title"), icon: "plus", color: "purple" },
                  { id: "import_workflow_csv", label: t("workflows.rowDialog.importCsv"), icon: "upload", color: "teal" },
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
              title: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfStatCards.label"), value: "0", icon: "GitBranch" },
                  { label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfStatCards.labelrunningInstances"), value: "0", icon: "Play" },
                  { label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfStatCards.labelcompleted"), value: "0", icon: "CheckCircle" },
                  { label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.wfStatCards.labelcancelled"), value: "0", icon: "XCircle" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "workflows",
      label: t("workflows.workflows.title"),
      type: "entity",
      entityConfig: workflowsTableConfig(t),
      createForm: newWorkflowForm(t),
      createLabel: t("workflows.forms.newWorkflow.title"),
      createAction: "createWorkflow",
    },
    {
      id: "versions",
      label: t("workflows.versions.title"),
      type: "entity",
      entityConfig: workflowVersionsTableConfig(t),
    },
    {
      id: "instances",
      label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.instances.label"),
      type: "entity",
      entityConfig: workflowInstancesTableConfig(t),
    },
    {
      id: "operations",
      label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.operations.label"),
      type: "entity",
      entityConfig: workflowTimersLateTableConfig(t),
    },
    {
      id: "deadLetters",
      label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.deadLetters.label"),
      type: "entity",
      entityConfig: workflowOutboxDeadTableConfig(t),
    },
    {
      id: "migrations",
      label: t("workflows.builtIn.moduleDashboardConfigs.workflowsModuleConfig.migrations.label"),
      type: "entity",
      entityConfig: workflowMigrationPlansTableConfig(t),
      createForm: newWorkflowMigrationPlanForm(t),
      createLabel: t("workflows.forms.migrationPlan.title"),
      createAction: "createMigrationPlan",
    },
    {
      id: "migrationResults",
      label: t("workflows.migration.resultsTitle"),
      type: "entity",
      entityConfig: workflowMigrationResultsTableConfig(t),
    },
  ],
})

// ─── Messages ─────────────────────────────────────────────────────────────────

export const messagesModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "messages",
  workspaceNav: businessWorkspaceNavigation("messages", t),
  title: t("messages.messages.title"),
  description: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.messages.description"),
  defaultTab: "messages",
  tabs: [
    {
      id: "dashboard",
      label: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "msg-quick-actions-section",
          widgets: [
            {
              id: "msg-quick-actions",
              type: "quick-actions",
              title: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.msgQuickActions.title"),
              width: "full",
              data: {
                columns: undefined,
                actions: [
                  { id: "new_message", label: t("messages.forms.newMessage.title"), icon: "plus", color: "blue" },
                  { id: "subscribe_record", label: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.subscribeRecord.label"), icon: "users", color: "green" },
                  { id: "unsubscribe_record", label: t("messages.forms.unsubscribe.submit"), icon: "refresh", color: "orange" },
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
              title: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.msgStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("messages.dashboard.totalMessages"), value: "0", icon: "MessageSquare" },
                  { label: t("messages.dashboard.emails"), value: "0", icon: "Mail" },
                  { label: t("messages.dashboard.comments"), value: "0", icon: "MessageCircle" },
                  { label: t("messages.dashboard.notifications"), value: "0", icon: "Bell" },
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
      createLabel: t("messages.forms.newMessage.title"),
      createAction: "createMessage",
    },
    {
      id: "message-batches",
      label: t("messages.builtIn.moduleDashboardConfigs.messagesModuleConfig.messageBatches.label"),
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
      createLabel: t("messages.forms.subscribe.submit"),
      createAction: "subscribeToRecord",
    },
  ],
})

// ─── Proposals ────────────────────────────────────────────────────────────────

export const proposalsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "proposals",
  title: t("proposals.proposals.title"),
  description: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposals.description"),
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.dashboard.label"),
      type: "dashboard",
      sections: [
        {
          id: "proposals-quick-actions-section",
          widgets: [
            {
              id: "proposals-quick-actions",
              type: "quick-actions",
              title: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposalsQuickActions.title"),
              width: "full",
              data: {
                columns: 3,
                actions: [
                  { id: "new_proposal", label: "New Proposal", icon: "plus", color: "blue" },
                  { id: "use_template", label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.useTemplate.label"), icon: "file", color: "green" },
                  { id: "review_pending", label: t("workspace.queues.proposalReview"), icon: "eye", color: "purple" },
                ],
              },
            },
          ],
        },
        {
          id: "proposals-kpis",
          widgets: [
            {
              id: "proposals-stat-cards",
              type: "stat-cards",
              title: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposalsStatCards.title"),
              width: "full",
              data: {
                stats: [
                  { label: t("proposals.proposalsClient.activeProposals"), value: "0", icon: "ClipboardList" },
                  { label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposalsStatCards.label"), value: "0", icon: "Send" },
                  { label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposalsStatCards.labelawarded"), value: "0", icon: "Award" },
                  { label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.proposalsStatCards.labelpipelineValue"), value: "$0", icon: "TrendingUp" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "proposals",
      label: t("proposals.proposals.title"),
      type: "entity",
      entityConfig: proposalsTableConfig(t, {
        formatProposalDisplayName: proposalPrimaryLabel,
      }),
      createForm: newProposalForm(t),
      createLabel: t("proposals.forms.newProposal.title"),
      createAction: "createProposal",
    },
    {
      id: "proposal-review",
      label: t("workspace.queues.proposalReview"),
      type: "entity",
      description: t("proposals.review.description"),
    },
    {
      id: "templates",
      label: t("proposals.builtIn.moduleDashboardConfigs.proposalsModuleConfig.templates.label"),
      type: "entity",
      entityConfig: proposalTemplatesTableConfig(t),
    },
  ],
})

// ─── POS ──────────────────────────────────────────────────────────────────────

export const posModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "pos",
  title: t("pos.admin.module.title"),
  description: t("pos.admin.module.description"),
  defaultTab: "register",
  tabs: [
    {
      id: "register",
      label: t("pos.admin.tabs.register"),
      type: "custom",
    },
    {
      id: "admin",
      label: t("pos.admin.tabs.admin"),
      type: "entity",
      entityConfig: posTerminalsAdminTableConfig(t),
    },
  ],
})

// ─── Fleet ────────────────────────────────────────────────────────────────────

export interface FleetModuleOptions {
  vehicles?: FleetFormOption[]
  employees?: FleetFormOption[]
  serviceTypes?: FleetFormOption[]
  journals?: FleetFormOption[]
  expenseAccounts?: FleetFormOption[]
  offsetAccounts?: FleetFormOption[]
}

export const fleetModuleConfig = (
  t: TFunction,
  {
    vehicles = [],
    employees = [],
    serviceTypes = [],
    journals = [],
    expenseAccounts = [],
    offsetAccounts = [],
  }: FleetModuleOptions = {},
): ModuleConfig => ({
  id: "fleet",
  title: t("fleet.title"),
  description: t("fleet.description"),
  defaultTab: "fleet-vehicles",
  tabs: [
    {
      id: "fleet-vehicles",
      label: t("fleet.subtitle"),
      type: "entity",
      entityConfig: fleetVehiclesTableConfig(t),
      createForm: newFleetVehicleForm(t),
      createLabel: t("fleet.create"),
      createAction: "createFleetVehicle",
    },
    {
      id: "fleet-driver-assignment",
      label: t("fleet.lifecycle.assignments.title"),
      type: "entity",
      entityConfig: fleetVehiclesTableConfig(t),
      createForm: assignFleetDriverForm(t, vehicles, employees),
      createLabel: t("fleet.lifecycle.assignments.action"),
      createAction: "assignFleetDriver",
    },
    {
      id: "fleet-service-records",
      label: t("fleet.lifecycle.service.title"),
      type: "entity",
      entityConfig: fleetServiceRecordsTableConfig(t),
      createForm: recordFleetServiceForm(
        t,
        vehicles,
        serviceTypes,
        journals,
        expenseAccounts,
        offsetAccounts,
      ),
      createLabel: t("fleet.lifecycle.service.action"),
      createAction: "recordFleetService",
    },
    {
      id: "fleet-inspections",
      label: t("fleet.lifecycle.inspections.title"),
      type: "entity",
      entityConfig: fleetInspectionsTableConfig(t),
      createForm: recordFleetInspectionForm(t, vehicles, employees),
      createLabel: t("fleet.lifecycle.inspections.action"),
      createAction: "recordFleetInspection",
    },
  ],
})
