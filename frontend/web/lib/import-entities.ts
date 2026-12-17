/**
 * Wizard import targets — mirrors `IMPORT_ENTITIES` in api-server/src/routes/import.rs.
 * `tableName` is the path segment / `import_job.table_name` sent to analyze, preview, and import APIs.
 *
 * Keep this module free of workspace-package runtime imports so repository checks
 * (e.g. `scripts/tests/alpha-import-coverage.test.mjs`) can load it directly under Node
 * before `pnpm install`.
 */
export type ImportEntityGroup =
  | "common"
  | "sales"
  | "purchasing"
  | "inventory"
  | "accounting"
  | "hr"
  | "helpdesk"
  | "manufacturing"
  | "other"

export type ImportEntityOption = {
  /** Unique wizard select value (may differ from tableName for aliases such as vendor). */
  wizardKey: string
  /** SpacetimeDB / api-server `table_name`. */
  tableName: string
  label: string
  labelKey: string
  group: ImportEntityGroup
  /** Duplicate-detection profile; defaults to tableName when omitted. */
  duplicateKind?: "contact" | "product" | "vendor"
}

export const IMPORT_ENTITY_GROUPS: { key: ImportEntityGroup; label: string; labelKey: string }[] = [
  { key: "common", label: "Common", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.common.label" },
  { key: "sales", label: "Sales & CRM", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.sales.label" },
  { key: "purchasing", label: "Purchasing", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.purchasing.label" },
  { key: "inventory", label: "Inventory", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.inventory.label" },
  { key: "accounting", label: "Accounting", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.accounting.label" },
  { key: "hr", label: "Human resources", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.hr.label" },
  { key: "helpdesk", label: "Helpdesk", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.helpdesk.label" },
  { key: "manufacturing", label: "Manufacturing", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.manufacturing.label" },
  { key: "other", label: "Other", labelKey: "settings.builtIn.importEntities.iMPORTENTITYGROUPS.other.label" },
]

/** Subset exposed in Settings guided import wizard (≥15 entities, grouped). */
export const WIZARD_IMPORT_ENTITIES: ImportEntityOption[] = [
  // Tier A — common operations
  { wizardKey: "contact", tableName: "contact", label: "Contacts", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.contact.label", group: "common", duplicateKind: "contact" },
  { wizardKey: "vendor", tableName: "contact", label: "Vendors (contacts)", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.vendor.label", group: "common", duplicateKind: "vendor" },
  { wizardKey: "lead", tableName: "lead", label: "Leads", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.lead.label", group: "common" },
  { wizardKey: "product", tableName: "product", label: "Products", labelKey: "settings.auditLog.products", group: "common", duplicateKind: "product" },
  { wizardKey: "sale_order", tableName: "sale_order", label: "Sale orders", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.saleOrder.label", group: "common" },
  { wizardKey: "purchase_order", tableName: "purchase_order", label: "Purchase orders", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.purchaseOrder.label", group: "common" },
  { wizardKey: "opportunity", tableName: "opportunity", label: "Opportunities", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.opportunity.label", group: "common" },
  { wizardKey: "task", tableName: "task", label: "Project tasks", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.task.label", group: "common" },
  { wizardKey: "account", tableName: "account", label: "Accounts", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.account.label", group: "common" },
  { wizardKey: "stock_quant", tableName: "stock_quant", label: "Stock quantities", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.stockQuant.label", group: "common" },
  // Sales & CRM
  { wizardKey: "sale_order_line", tableName: "sale_order_line", label: "Sale order lines", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.saleOrderLine.label", group: "sales" },
  { wizardKey: "project", tableName: "project", label: "Projects", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.project.label", group: "sales" },
  { wizardKey: "timesheet", tableName: "timesheet", label: "Timesheets", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.timesheet.label", group: "sales" },
  // Purchasing & inventory
  { wizardKey: "purchase_order_line", tableName: "purchase_order_line", label: "Purchase order lines", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.purchaseOrderLine.label", group: "purchasing" },
  { wizardKey: "supplier_info", tableName: "supplier_info", label: "Supplier info", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.supplierInfo.label", group: "purchasing" },
  { wizardKey: "warehouse", tableName: "warehouse", label: "Warehouses", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.warehouse.label", group: "inventory" },
  { wizardKey: "stock_location", tableName: "stock_location", label: "Stock locations", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.stockLocation.label", group: "inventory" },
  { wizardKey: "lot", tableName: "lot", label: "Lots / serials", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.lot.label", group: "inventory" },
  // Accounting
  { wizardKey: "account_move", tableName: "account_move", label: "Journal entries", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.accountMove.label", group: "accounting" },
  { wizardKey: "tax_rate", tableName: "tax_rate", label: "Tax rates", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.taxRate.label", group: "accounting" },
  { wizardKey: "budget", tableName: "budget", label: "Budgets", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.budget.label", group: "accounting" },
  // HR (Tier B)
  { wizardKey: "hr_employee", tableName: "hr_employee", label: "Employees", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.hrEmployee.label", group: "hr" },
  { wizardKey: "hr_department", tableName: "hr_department", label: "Departments", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.hrDepartment.label", group: "hr" },
  { wizardKey: "hr_leave", tableName: "hr_leave", label: "Leave requests", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.hrLeave.label", group: "hr" },
  { wizardKey: "hr_contract", tableName: "hr_contract", label: "Contracts", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.hrContract.label", group: "hr" },
  { wizardKey: "hr_payslip", tableName: "hr_payslip", label: "Payslips", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.hrPayslip.label", group: "hr" },
  // Helpdesk (Tier B)
  { wizardKey: "helpdesk_ticket", tableName: "helpdesk_ticket", label: "Tickets", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.helpdeskTicket.label", group: "helpdesk" },
  { wizardKey: "helpdesk_team", tableName: "helpdesk_team", label: "Teams", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.helpdeskTeam.label", group: "helpdesk" },
  { wizardKey: "helpdesk_stage", tableName: "helpdesk_stage", label: "Stages", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.helpdeskStage.label", group: "helpdesk" },
  // Manufacturing (Tier B)
  { wizardKey: "manufacturing_order", tableName: "manufacturing_order", label: "Manufacturing orders", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.manufacturingOrder.label", group: "manufacturing" },
  { wizardKey: "bom", tableName: "bom", label: "Bills of materials", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.bom.label", group: "manufacturing" },
  { wizardKey: "workcenter", tableName: "workcenter", label: "Work centers", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.workcenter.label", group: "manufacturing" },
  // Other
  { wizardKey: "expense", tableName: "expense", label: "Expenses", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.expense.label", group: "other" },
  { wizardKey: "subscription", tableName: "subscription", label: "Subscriptions", labelKey: "settings.builtIn.importEntities.wIZARDIMPORTENTITIES.subscription.label", group: "other" },
]

export function wizardEntityByKey(wizardKey: string): ImportEntityOption | undefined {
  return WIZARD_IMPORT_ENTITIES.find((item) => item.wizardKey === wizardKey)
}

export function wizardEntitiesForGroup(group: ImportEntityGroup): ImportEntityOption[] {
  return WIZARD_IMPORT_ENTITIES.filter((item) => item.group === group)
}
