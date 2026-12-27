import type { NavGroup } from "./navigation-catalog"

interface WorkspaceDestination {
  surfaceId: string
  tab?: string
  section?: string
  key: string
  label: string
  aliases: string
}

const destinations: readonly WorkspaceDestination[] = [
  // Accounting
  { surfaceId: "accounting", tab: "invoices", key: "customerInvoices", label: "Customer invoices", aliases: "invoice receivable ar customer payment billing" },
  { surfaceId: "accounting", tab: "bills", key: "vendorBills", label: "Vendor bills", aliases: "bill payable ap supplier vendor" },
  { surfaceId: "accounting", tab: "journal-entries", key: "journalEntries", label: "Journal entries", aliases: "journal entry gl general ledger posting move" },
  { surfaceId: "accounting", tab: "accounts", key: "chartOfAccounts", label: "Chart of accounts", aliases: "coa chart accounts ledger account" },
  { surfaceId: "accounting", tab: "bank-statements", key: "bankStatements", label: "Bank statements", aliases: "bank feed reconciliation banking treasury" },
  { surfaceId: "accounting", tab: "payments", key: "accountingPayments", label: "Payments", aliases: "payment receipt disbursement settlement" },
  { surfaceId: "accounting", tab: "period-close", key: "periodClose", label: "Period close", aliases: "period close month end year end lock closing" },
  { surfaceId: "accounting", tab: "taxes", key: "taxes", label: "Taxes", aliases: "tax vat gst rate fiscal" },
  { surfaceId: "accounting", tab: "budgets", key: "budgets", label: "Budgets", aliases: "budget variance forecast plan" },
  { surfaceId: "accounting", tab: "fixed-assets", key: "fixedAssets", label: "Fixed assets", aliases: "fixed asset depreciation amortization" },

  // Reports
  { surfaceId: "reports", tab: "trial-balance", key: "trialBalance", label: "Trial balance", aliases: "trial balance debit credit ledger report" },
  { surfaceId: "reports", tab: "statements", key: "financialStatements", label: "Financial statements", aliases: "balance sheet profit loss income p&l" },
  { surfaceId: "reports", tab: "vat-report", key: "vatReport", label: "VAT report", aliases: "vat tax return filing summary" },
  { surfaceId: "reports", tab: "pivot-explorer", key: "pivotExplorer", label: "Pivot explorer", aliases: "pivot table analytics slice dice explorer" },
  { surfaceId: "reports", tab: "query-builder", key: "queryBuilder", label: "Query builder", aliases: "query builder custom report ad hoc" },

  // Sales
  { surfaceId: "sales", tab: "orders", key: "quotations", label: "Quotations and sales orders", aliases: "quotation quote sales order" },
  { surfaceId: "sales", tab: "pricelists", key: "pricelists", label: "Pricelists", aliases: "pricelist pricing discount tier" },
  { surfaceId: "sales", tab: "deliveries", key: "salesDeliveries", label: "Sales deliveries", aliases: "shipment dispatch fulfillment outbound" },

  // CRM
  { surfaceId: "crm", tab: "contacts", key: "contacts", label: "Contacts", aliases: "contact customer vendor partner directory" },
  { surfaceId: "crm", tab: "leads", key: "leads", label: "Leads", aliases: "lead prospect inquiry funnel" },
  { surfaceId: "crm", tab: "opportunities", key: "opportunities", label: "Opportunities", aliases: "opportunity deal pipeline stage" },

  // Purchasing
  { surfaceId: "purchasing", tab: "orders", key: "purchaseOrders", label: "Purchase orders", aliases: "purchase po supplier order procurement" },
  { surfaceId: "purchasing", tab: "vendors", key: "vendors", label: "Vendors", aliases: "vendor supplier directory procurement" },
  { surfaceId: "purchasing", tab: "requisitions", key: "purchaseAgreements", label: "Purchase agreements", aliases: "requisition blanket agreement rfq tender" },

  // Inventory
  { surfaceId: "inventory", tab: "products", key: "productCatalog", label: "Products", aliases: "product catalog sku item" },
  { surfaceId: "inventory", tab: "transfers", key: "stockTransfers", label: "Stock transfers", aliases: "stock transfer delivery movement picking" },
  { surfaceId: "inventory", tab: "stock", key: "stockOnHand", label: "Stock on hand", aliases: "stock quant inventory balance availability" },
  { surfaceId: "inventory", tab: "cycle-counts", key: "cycleCounts", label: "Cycle counts", aliases: "cycle counts stocktake inventory audit variance" },
  { surfaceId: "inventory", tab: "replenishment", key: "replenishmentRules", label: "Replenishment rules", aliases: "replenishment reorder point min max" },
  { surfaceId: "inventory", tab: "product-categories", key: "productCategories", label: "Product categories", aliases: "product category catalog taxonomy" },

  // Helpdesk
  { surfaceId: "helpdesk", tab: "tickets", key: "helpdeskTickets", label: "Support tickets", aliases: "helpdesk ticket support issue sla" },

  // HR
  { surfaceId: "hr", tab: "employees", key: "employees", label: "Employees", aliases: "employee staff directory team hr" },
  { surfaceId: "hr", tab: "leaves", key: "leaveRequests", label: "Leave requests", aliases: "leave request time off vacation absence pto" },
  { surfaceId: "hr", tab: "payslips", key: "payslips", label: "Payslips", aliases: "payslip payroll salary wage" },
  { surfaceId: "hr", tab: "attendance", key: "attendance", label: "Attendance", aliases: "attendance punch clock in hours" },

  // Projects
  { surfaceId: "projects", tab: "projects", key: "projectsList", label: "Projects list", aliases: "project portfolio client engagement" },
  { surfaceId: "projects", tab: "timesheets", key: "timesheets", label: "Timesheets", aliases: "timesheet billable hours time tracking" },

  // Manufacturing
  { surfaceId: "manufacturing", tab: "boms", key: "billsOfMaterials", label: "Bills of materials (BOMs)", aliases: "bom boms bill of materials recipe components" },
  { surfaceId: "manufacturing", tab: "workorders", key: "workOrders", label: "Work orders", aliases: "work order shop floor routing operation" },
  { surfaceId: "manufacturing", tab: "workcenters", key: "workCenters", label: "Work centers", aliases: "work center machine line capacity" },

  // Subscriptions
  { surfaceId: "subscriptions", tab: "due-to-bill", key: "subscriptionBilling", label: "Subscription billing", aliases: "subscription recurring invoice billing renewal" },
  { surfaceId: "subscriptions", tab: "plans", key: "subscriptionPlans", label: "Subscription plans", aliases: "subscription plan pricing recurring tier" },

  // Expenses
  { surfaceId: "expenses", tab: "operations", key: "captureReceipt", label: "Capture receipt", aliases: "receipt capture expense upload ocr" },
  { surfaceId: "expenses", tab: "expense-sheets", key: "expenseReports", label: "Expense reports", aliases: "expense claim reimbursement report" },

  // Fleet
  { surfaceId: "fleet", tab: "fleet-service-records", key: "fleetServiceRecords", label: "Fleet service records", aliases: "fleet maintenance repair service log vehicle" },
  { surfaceId: "fleet", tab: "fleet-inspections", key: "fleetInspections", label: "Fleet inspections", aliases: "fleet inspection checklist safety vehicle" },

  // Documents
  { surfaceId: "documents", tab: "document-templates", key: "documentTemplates", label: "Document templates", aliases: "document template editor" },
  { surfaceId: "documents", tab: "knowledge-base", key: "knowledgeBase", label: "Knowledge base", aliases: "knowledge base wiki articles docs" },

  // Workflows
  { surfaceId: "workflows", tab: "builder", key: "workflowBuilder", label: "Workflow builder", aliases: "workflow builder automation designer flow" },
  { surfaceId: "workflows", tab: "instances", key: "workflowInstances", label: "Workflow instances", aliases: "workflow run instance execution history" },

  // Settings
  { surfaceId: "settings", section: "organization", key: "organizationSettings", label: "Organization settings", aliases: "company organization fiscal currency branding settings" },
  { surfaceId: "settings", section: "appearance", key: "appearanceSettings", label: "Appearance settings", aliases: "theme dark mode palette density preferences" },
]

/** Navigation suggestions inherit the exact admitted, authorized parent surface. */
export function buildCommandWorkspaceLinks(
  groups: readonly NavGroup[],
  t: (key: string, options: { defaultValue: string }) => string,
) {
  const parents = new Map(groups.flatMap((group) => group.items).map((item) => [item.surfaceId, item]))
  return destinations.flatMap((destination) => {
    const parent = parents.get(destination.surfaceId)
    if (!parent) return []
    const params = new URLSearchParams(
      destination.section ? { section: destination.section } : { tab: destination.tab ?? "" },
    )
    return [{
      ...parent,
      href: `${parent.href}?${params}`,
      label: t(`commandPalette.workspaces.${destination.key}`, { defaultValue: destination.label }),
      keywords: destination.aliases,
    }]
  })
}
