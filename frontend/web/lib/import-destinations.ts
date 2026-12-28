import { CSV_IMPORT_CONTRACTS } from "@lumiere/ui/lib/csv-import-columns"
import {
  isFirstOrgNavigationAdmitted,
  PRODUCT_SURFACES,
} from "@lumiere/ui/lib/product-surface-catalog"
import {
  isWorkspaceHrefVisible,
  isWorkspaceImportTargetVisible,
  type WorkspaceProfile,
} from "@lumiere/ui/lib/workspace-profile"
import { historicalPaymentReplayIsCallable } from "../app/(modules)/accounting/historical-payment-replay-capability"
import { alphaImportCoverage, type AlphaImportCoverage } from "./alpha-import-discovery"
import { trackedImportEntity } from "./guided-import-request"
import { wizardEntityByKey } from "./import-entities"
import type { ImportCapability } from "./import-workflow"

// Tabs that own the registered import action. Never turn evidence paths,
// source labels, or runtime capability URLs into navigation targets.
const tabs: Record<string, string> = {
  customer_sales_backfill: "customer-sales",
  shop_sales_backfill: "shop-sales",
  inventory_count_backfill: "recorded-counts",
  contact: "contacts",
  purchase_order: "orders",
  purchase_order_line: "lines",
  supplier_info: "vendors",
  account: "accounts",
  analytic_account: "analytic",
  tax_rate: "taxes",
  budget: "budgets",
  budget_line: "budgets",
  account_move_line: "journal-entries",
  journal_bundle: "journal-entries",
  outstanding_documents: "journal-entries",
  historical_documents_for_payment_replay: "journal-entries",
  bank_statement_staging: "payment-operations",
  uom_category: "products",
  uom: "products",
  product_category: "product-categories",
  product: "products",
  product_variant: "products",
  warehouse: "warehouses",
  stock_location: "locations",
  stock_quant: "stock",
  hr_department: "departments",
  expense: "expenses",
  expense_sheet: "expense-sheets",
  report_template: "report-templates",
  analytics_metric: "analytics-metrics",
  knowledge_category: "knowledge-base",
  knowledge_article: "knowledge-base",
  tasks: "tasks",
  manufacturing_order: "orders",
  bom: "boms",
  bom_line: "boms",
  workcenter: "workcenters",
  project: "projects",
  timesheet: "timesheets",
  hr_leave: "leaves",
  hr_leave_type: "leaves",
  hr_contract: "contracts",
  hr_payslip: "payslips",
  hr_payroll_structure: "payslips",
  hr_salary_rule: "payslips",
  hr_job_position: "job-positions",
  hr_resource: "job-positions",
  helpdesk_ticket: "tickets",
  helpdesk_team: "teams",
  helpdesk_stage: "stages",
  helpdesk_sla: "slas",
}

export function destinationLabel(entry: AlphaImportCoverage) {
  const target = entry.native.kind === "csv" ? entry.native.target : ""
  if (target === "uom") return "Units of measure"
  if (target === "uom_category") return "Unit categories"
  return (
    wizardEntityByKey(target)?.label ??
    entry.id.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase())
  )
}

export type DestinationAccess = {
  companyId: number
  profile: WorkspaceProfile
  isAdmin: boolean
  allowed: (resource: string, action: "read" | "create" | "write") => boolean
}

export function destinationActions(entry: AlphaImportCoverage, access: DestinationAccess) {
  const { companyId, profile, isAdmin, allowed } = access
  if (!Number.isSafeInteger(companyId) || companyId < 1 || entry.native.kind === "none") return {}

  const wizardTarget = entry.native.kind === "csv" ? entry.native.target : ""
  const resource = trackedImportEntity(wizardTarget)
  const canCreate = !!wizardTarget && allowed(resource, "create")
  const wizard =
    entry.entryPoints.some((point) => point.availability === "wizard_profile") &&
    isWorkspaceImportTargetVisible(profile, wizardTarget) &&
    allowed("module:settings", "read") &&
    canCreate
      ? wizardEntityByKey(wizardTarget)
      : undefined
  const columns = canCreate
    ? Object.values(CSV_IMPORT_CONTRACTS).find((contract) => contract.resource === resource)
    : undefined

  const owner = entry.entryPoints.find(
    (point) => point.availability !== "wizard_profile" && point.surface !== "settings",
  )
  const canonicalSurfaceId =
    owner?.surface === "products" || owner?.surface === "warehouse"
      ? "inventory"
      : owner?.surface
  const surface = PRODUCT_SURFACES.find((item) => item.id === canonicalSurfaceId)
  if (
    !owner ||
    !surface?.href ||
    !surface.requiredCapability ||
    !isWorkspaceHrefVisible(profile, surface.href) ||
    !isFirstOrgNavigationAdmitted(surface.id, isAdmin) ||
    !allowed(surface.requiredCapability, "read")
  )
    return { wizard, columns: wizard ? columns : undefined }

  if (
    owner.availability === "historical_payment_contract" &&
    (!historicalPaymentReplayIsCallable() ||
      !allowed("account_move", "create") ||
      !allowed("account_move_line", "create") ||
      !allowed("account_move", "write") ||
      !allowed("payment_transaction", "read") ||
      !allowed("payment_reconciliation", "create"))
  )
    return { wizard }

  const params = new URLSearchParams()
  if (tabs[entry.id]) params.set("tab", tabs[entry.id])
  params.set("companyId", String(companyId))
  return { wizard, columns, owner: { name: surface.id, href: `${surface.href}?${params}` } }
}

export function matchingDestinations(target: string, capabilities?: readonly ImportCapability[]) {
  return alphaImportCoverage.filter((entry) => {
    const saved = entry.savedTask
    if (
      "capability" in saved &&
      capabilities?.some(
        (item) => item.key === saved.capability && item.targetEntities.includes(target),
      )
    )
      return true
    return (
      entry.native.kind === "csv" &&
      (entry.native.target === target || trackedImportEntity(entry.native.target) === target)
    )
  })
}

/** Only an exact runtime match may take the operator back to the existing
 * preview. The owning preview checks row shape, scope and approval again. */
export function taskPreviewCapability(
  entry: AlphaImportCoverage,
  target: string,
  capabilities?: readonly ImportCapability[],
) {
  const saved = entry.savedTask
  if (
    saved.state !== "native_preview" &&
    saved.state !== "reviewed_records" &&
    saved.state !== "task_execution"
  )
    return undefined
  return capabilities?.find(
    (item) =>
      item.key === saved.capability &&
      item.module === (entry.id === "tasks" ? "projects" : entry.module) &&
      item.readiness === saved.state &&
      !item.blockingReason &&
      item.targetEntities.includes(target),
  )
}
