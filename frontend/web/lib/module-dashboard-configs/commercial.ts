import type { TFunction } from "i18next"
import { businessWorkspaceNavigation } from "../business-workspace-navigation"
import {
  contactPrimaryLabel,
  proposalPrimaryLabel,
  saleOrderPrimaryLabel,
} from "@lumiere/stdb/read-models"
import {
  type DashboardConfig,
  type ModuleConfig,
  proposalsTableConfig,
  proposalTemplatesTableConfig,
  newProposalForm,
  posTerminalsAdminTableConfig,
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
} from "@lumiere/ui"

// ─── Sales ────────────────────────────────────────────────────────────────────

export const salesDashboard: DashboardConfig = {
  id: "sales",
  title: "Sales",
  description: "Revenue performance, pipeline health, and deal activity",
  sections: [
    {
      id: "sales-quick-actions-section",
      widgets: [
        {
          id: "sales-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_sale_order", label: "New quotation", icon: "file", color: "blue" },
              { id: "create_pricelist", label: "New Pricelist", icon: "settings", color: "purple" },
              { id: "new_delivery", label: "New Delivery", icon: "package", color: "green" },
              { id: "view_pipeline", label: "View Pipeline", icon: "trending", color: "teal" },
              {
                id: "create_commission_plan",
                label: "Commission plan",
                icon: "users",
                color: "orange",
              },
              {
                id: "create_sale_contract",
                label: "Sale contract",
                icon: "file",
                color: "teal",
              },
              {
                id: "create_integration_intent",
                label: "Fiscal/carrier intent",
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
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Revenue MTD", value: "—", icon: "TrendingUp" },
              { label: "Orders Closed", value: "—", icon: "ShoppingCart" },
              { label: "Avg Deal Size", value: "—", icon: "DollarSign" },
              { label: "Win Rate", value: "—", icon: "Target" },
            ],
          },
        },
      ],
    },
    {
      id: "sales-exception-queues",
      title: "Exception queues",
      widgets: [
        {
          id: "sales-exception-queue-cards",
          type: "stat-cards",
          title: "Live exceptions",
          width: "full",
          data: {
            stats: [
              { label: "Awaiting approval", value: "—", icon: "FileText", testId: "sales-queue-to-approve" },
              { label: "Sent quotations", value: "—", icon: "CheckCircle", testId: "sales-queue-sent" },
              { label: "Credit holds", value: "—", icon: "AlertCircle", testId: "sales-queue-credit" },
              { label: "Returns to receive", value: "—", icon: "package", testId: "sales-queue-returns" },
              { label: "Open deliveries", value: "—", icon: "cart", testId: "sales-queue-pickings" },
            ],
          },
        },
      ],
    },
    {
      id: "sales-charts",
      title: "Trends",
      widgets: [
        {
          id: "sales-revenue-trend",
          type: "area-chart",
          title: "Monthly Revenue",
          width: "2/3",
          data: {
            xAxisKey: "month",
            series: [
              { name: "Revenue", color: "hsl(var(--chart-1))" },
              { name: "Target", color: "hsl(var(--muted-foreground))" },
            ],
            values: [],
          },
        },
        {
          id: "sales-by-rep",
          type: "metrics",
          title: "Top Sales Reps",
          width: "1/3",
          data: { metrics: [] },
        },
        {
          id: "sales-orders-by-state",
          type: "donut-chart",
          title: "Orders by State",
          width: "1/3",
          data: { segments: [] },
        },
      ],
    },
    {
      id: "sales-breakdown",
      title: "Product Mix",
      widgets: [
        {
          id: "sales-by-product",
          type: "bar-chart",
          title: "Revenue by Product Line",
          width: "full",
          data: {
            categoryKey: "product",
            series: [{ name: "Revenue", color: "hsl(var(--chart-1))" }],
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
  title: "Sales",
  description: "Revenue performance, pipeline health, and deal activity",
  defaultTab: "orders",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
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
      label: "Order Lines",
      type: "entity",
      entityConfig: saleOrderLinesTableConfig(t),
    },
    {
      id: "pricelists",
      label: "Pricelists",
      type: "entity",
      entityConfig: pricelistsTableConfig(t),
      createForm: newPricelistForm(t),
      createLabel: "New Pricelist",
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
      label: "Deliveries",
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
  title: "CRM",
  description: "Lead pipeline, customer lifecycle, and relationship health",
  sections: [
    {
      id: "crm-quick-actions-section",
      widgets: [
        {
          id: "crm-quick-actions",
          type: "quick-actions",
          title: "Quick Actions",
          width: "full",
          data: {
            columns: 4,
            actions: [
              { id: "create_lead", label: "Add Lead", icon: "plus", color: "blue" },
              { id: "create_opportunity", label: "Add Opportunity", icon: "trending", color: "green" },
              { id: "create_contact", label: "Add Contact", icon: "users", color: "teal" },
              { id: "log_activity", label: "Log Activity", icon: "bell", color: "orange" },
              { id: "create_forecast_snapshot", label: "Snapshot forecast", icon: "trending", color: "purple" },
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
          title: "Key Metrics",
          width: "full",
          data: {
            stats: [
              { label: "Active Leads", value: "—", icon: "Users" },
              { label: "Pipeline Value", value: "—", icon: "TrendingUp" },
              { label: "Win Rate", value: "—", icon: "Target" },
              { label: "Churn Rate", value: "—", icon: "UserMinus" },
            ],
          },
        },
      ],
    },
    {
      id: "crm-pipeline",
      title: "Pipeline",
      widgets: [
        {
          id: "crm-by-stage",
          type: "bar-chart",
          title: "Leads by Stage",
          width: "1/2",
          data: {
            categoryKey: "stage",
            layout: "horizontal",
            series: [{ name: "Count", color: "hsl(var(--chart-1))" }],
            values: [],
          },
        },
        {
          id: "crm-opportunity-funnel",
          type: "funnel-chart",
          title: "Opportunity Funnel",
          width: "1/2",
          data: { stages: [] },
        },
        {
          id: "crm-pipeline-health",
          type: "metrics",
          title: "Pipeline Health",
          width: "1/2",
          data: { metrics: [] },
        },
      ],
    },
    {
      id: "crm-activity",
      title: "Recent Activity",
      widgets: [
        {
          id: "crm-recent-contacts",
          type: "table",
          title: "Recent Contacts",
          width: "full",
          data: {
            columns: [
              { key: "name", label: "Name" },
              { key: "company", label: "Company" },
              { key: "stage", label: "Stage" },
              { key: "value", label: "Value", align: "right" },
              { key: "lastContact", label: "Last Contact" },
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
  title: "CRM",
  description: "Lead pipeline, customer lifecycle, and relationship health",
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: crmDashboard.sections,
    },
    {
      id: "leads",
      label: "Leads",
      type: "entity",
      entityConfig: leadsTableConfig(t),
      createForm: newLeadForm(t),
      createLabel: "New Lead",
      createAction: "createLead",
      createPermission: { resource: "lead", action: "create" },
    },
    {
      id: "opportunities",
      label: "Opportunities",
      type: "entity",
      entityConfig: opportunitiesTableConfig(t),
      createForm: newOpportunityForm(t),
      createLabel: "New Opportunity",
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
      label: "Contacts",
      type: "entity",
      entityConfig: contactsTableConfig(t, {
        formatContactDisplayName: contactPrimaryLabel,
      }),
      createForm: newContactForm(t),
      createLabel: "New Contact",
      createAction: "createContact",
      createPermission: { resource: "contact", action: "create" },
    },
    {
      id: "activities",
      label: "Activities",
      type: "entity",
      entityConfig: activitiesTableConfig(t),
      createForm: newActivityForm(t),
      createLabel: "Log Activity",
      createAction: "createActivity",
    },
  ],
})

// ─── Proposals ────────────────────────────────────────────────────────────────

export const proposalsModuleConfig = (t: TFunction): ModuleConfig => ({
  id: "proposals",
  title: "Proposals",
  description: "Business proposals, tenders, and RFP responses — AI-powered drafting and analysis",
  defaultTab: "dashboard",
  tabs: [
    {
      id: "dashboard",
      label: "Dashboard",
      type: "dashboard",
      sections: [
        {
          id: "proposals-quick-actions-section",
          widgets: [
            {
              id: "proposals-quick-actions",
              type: "quick-actions",
              title: "Quick Actions",
              width: "full",
              data: {
                columns: 3,
                actions: [
                  { id: "new_proposal", label: "New Proposal", icon: "plus", color: "blue" },
                  { id: "use_template", label: "Use Template", icon: "file", color: "green" },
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
              title: "Overview",
              width: "full",
              data: {
                stats: [
                  { label: "Active Proposals", value: "0", icon: "ClipboardList" },
                  { label: "Submitted", value: "0", icon: "Send" },
                  { label: "Awarded", value: "0", icon: "Award" },
                  { label: "Pipeline Value", value: "$0", icon: "TrendingUp" },
                ],
              },
            },
          ],
        },
      ],
    },
    {
      id: "proposals",
      label: "Proposals",
      type: "entity",
      entityConfig: proposalsTableConfig(t, {
        formatProposalDisplayName: proposalPrimaryLabel,
      }),
      createForm: newProposalForm(t),
      createLabel: "New Proposal",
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
      label: "Templates",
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
