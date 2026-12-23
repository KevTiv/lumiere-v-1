import {
  buildWidgets,
  financeDuties,
  generateReport,
  settleStatement,
  type WorkspaceToolsConfig,
} from "@lumiere/ui/lib/workspace-access"
import { ownerQueueRoutes } from "./owner-queues"

type Scope = Pick<WorkspaceToolsConfig, "organizationId" | "companyId">

export function accountingWorkspace(
  scope: Scope,
  counts: { overdue?: number; drafts?: number } = {},
): WorkspaceToolsConfig {
  const { overdueInvoices, draftBills } = ownerQueueRoutes
  return {
    ...scope,
    readResource: "module:accounting",
    duties: financeDuties.accounting,
    readSources: {
      invoices: ["account_move"],
      bills: ["account_move"],
      "journal-entries": ["account_move"],
      "bank-statements": ["account_bank_statement", "account_bank_statement_line"],
      "move-lines": ["account_move_line"],
      "payment-operations": ["account_payment"],
      "account-journals": ["account_journal"],
    },
    shortcuts: [
      {
        id: "overdue",
        tab: overdueInvoices.tab,
        query: { ownerQueue: overdueInvoices.value },
        label: "Overdue invoices",
        count: counts.overdue,
      },
      {
        id: "drafts",
        tab: draftBills.tab,
        query: { ownerQueue: draftBills.value },
        label: "Draft bills",
        count: counts.drafts,
      },
      { id: "bank", tab: "bank-statements", label: "Bank statements", prioritizeFor: settleStatement },
      { id: "ledger", tab: "move-lines", label: "Journal items" },
      { id: "close", tab: "period-close", label: "Period close" },
      {
        id: "payments",
        tab: "payment-operations",
        label: "Payment operations",
        requires: [["payment", "reconcile"]],
      },
      { id: "entries", tab: "journal-entries", label: "Journal entries" },
      { id: "journals", tab: "account-journals", label: "Journal setup" },
    ],
  }
}

export function reportsWorkspace(
  scope: Scope,
  counts: { drafts?: number; generated?: number } = {},
): WorkspaceToolsConfig {
  return {
    ...scope,
    readResource: "module:reports",
    duties: financeDuties.reports,
    readSources: {
      reports: ["financial_report"],
      statements: ["financial_report"],
      "trial-balance": ["financial_report", "trial_balance"],
      "vat-report": ["financial_report"],
      "scheduled-reports": ["scheduled_report"],
      "report-templates": ["report_template"],
    },
    shortcuts: [
      {
        id: "generated",
        tab: "reports",
        query: { filter: "state:generated" },
        label: "Generated reports",
        count: counts.generated,
      },
      { id: "trial", tab: "trial-balance", label: "Trial balance" },
      { id: "statements", tab: "statements", label: "Statements" },
      { id: "vat", tab: "vat-report", label: "VAT" },
      {
        id: "drafts",
        tab: "reports",
        query: { filter: "state:draft" },
        label: "Draft reports",
        count: counts.drafts,
        prioritizeFor: generateReport,
      },
      { id: "scheduled", tab: "scheduled-reports", label: "Scheduled reports" },
      { id: "templates", tab: "report-templates", label: "Report templates" },
      { id: "builder", tab: "query-builder", label: "Build a widget", requires: buildWidgets.requires },
    ],
    columnPresets: {
      "trial-balance": [
        {
          label: "Closing balances",
          columns: ["accountCode", "accountName", "closingDebit", "closingCredit"],
        },
        { label: "Period movement", columns: ["accountCode", "accountName", "periodDebit", "periodCredit"] },
      ],
      reports: [
        { label: "Review status", columns: ["name", "state", "generatedAt"] },
        { label: "Reporting periods", columns: ["name", "dateFrom", "dateTo", "state"] },
      ],
    },
  }
}
