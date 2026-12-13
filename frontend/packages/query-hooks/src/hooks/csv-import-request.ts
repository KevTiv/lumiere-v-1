import { IMPORT_JOB_STATUSES, type ImportJobStatus } from "@lumiere/erp-shared/import-workflow-states"

/** Authenticated tracked imports use the dedicated API; no unpublished SDK is assumed. */
export type TrackedCsvImportScope = {
  /** Server-owned original-source admission; never a client clean flag. */
  sourceAdmissionId?: string
  reviewTaskId?: string
  companyId?: bigint | number | string
  currencyId?: bigint | number | string
  /** Cache scope for an org-only import that changes company-scoped product reads. */
  cacheCompanyId?: bigint | number | string
}

export type CsvImportRequest = {
  organizationId: string
  entity: string
  requestId: string
  csvData: string
  fileName: string
  sourceAdmissionId?: string
  reviewTaskId?: string
  companyId?: string
  currencyId?: string
  cacheCompanyId?: string
}

export type CsvReceiptLookup = Pick<CsvImportRequest, "entity" | "requestId" | "companyId" | "currencyId">

export const SUBMITTED_ROW_ENTITIES = [
  "mrp_production", "mrp_bom", "mrp_workcenter",
  "project_project", "project_task", "project_timesheet",
  "hr_leave", "hr_contract", "hr_payslip",
] as const

export type SubmittedRowEntity = (typeof SUBMITTED_ROW_ENTITIES)[number]

export function supportsSubmittedRows(entity: string): entity is SubmittedRowEntity {
  return SUBMITTED_ROW_ENTITIES.some(candidate => candidate === entity)
}

/** Canonical job tables whose reviewed rows can resume from a saved task. */
export const SAVED_NATIVE_ENTITIES = ["product", "contact", "stock_location", ...SUBMITTED_ROW_ENTITIES] as const
export type SavedNativeEntity = (typeof SAVED_NATIVE_ENTITIES)[number]

export function supportsSavedNativeImport(entity: string): entity is SavedNativeEntity {
  return SAVED_NATIVE_ENTITIES.some(candidate => candidate === entity)
}

export type CsvImportReceipt = {
  ok: true
  entity: string
  requestId: string
  jobId: string
  status: ImportJobStatus
  totalRows: number
  rowsImported: number
  errorRows: number
  errors: { id: string; jobId: string; rowNumber: number; fieldName?: string | null; errorMessage: string }[]
  errorsRedacted: boolean
  recordsCompanyId?: string
  /** Native records saved by the exact import job, in submitted row order. */
  records?: { recordId: string; rowNumber: number }[]
}

/** These tables lack a governed read projection; never claim an exact result for them. */
export function supportsTrackedCsvImport(entity: string): boolean {
  return !["country", "currency", "currency_rate", "uom_category", "knowledge_article_category", "product_variant", "hr_expense_sheet"].includes(entity)
}

export function createCsvImportRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function decimalId(value: unknown): string {
  const id = String(value ?? "")
  if (!/^[1-9]\d*$/.test(id) || BigInt(id) > 18446744073709551615n ||
    (typeof value === "number" && !Number.isSafeInteger(value))) throw new Error("Invalid import scope or job ID")
  return id
}

export function createCsvImportRequest(
  organizationId: bigint, entity: string, csvData: string, fileName: string,
  scope: TrackedCsvImportScope = {}, requestId = createCsvImportRequestId(),
): CsvImportRequest {
  if (scope.reviewTaskId !== undefined && !/^[a-f0-9]{32}$/.test(scope.reviewTaskId)) throw new Error("Invalid saved review identity")
  if (scope.sourceAdmissionId !== undefined && !/^[a-f0-9]{32}$/.test(scope.sourceAdmissionId)) throw new Error("Invalid source admission identity")
  if (/\.xlsx$/i.test(fileName) && !scope.sourceAdmissionId) throw new Error("Select the workbook again to inspect its original source before importing.")
  if (!/^[a-z][a-z0-9_]*$/.test(entity) || !/^[a-f0-9]{32}$/.test(requestId)) throw new Error("Invalid import request")
  return {
    organizationId: decimalId(organizationId), entity, csvData, fileName, requestId,
    ...(scope.sourceAdmissionId !== undefined ? { sourceAdmissionId: scope.sourceAdmissionId } : {}),
    ...(scope.reviewTaskId !== undefined ? { reviewTaskId: scope.reviewTaskId } : {}),
    companyId: decimalId(scope.companyId),
    ...(scope.currencyId !== undefined ? { currencyId: decimalId(scope.currencyId) } : {}),
    ...(scope.cacheCompanyId !== undefined ? { cacheCompanyId: decimalId(scope.cacheCompanyId) } : {}),
  }
}

export function csvImportRequestPath(request: CsvReceiptLookup, lookup = false): string {
  const path = `/api/import/${encodeURIComponent(request.entity)}`
  if (!lookup) return path
  const params = new URLSearchParams()
  if (request.companyId) params.set("companyId", request.companyId)
  if (request.currencyId) params.set("currencyId", request.currencyId)
  if (supportsSubmittedRows(request.entity)) params.set("includeSubmittedRows", "true")
  return `${path}/requests/${request.requestId}${params.size ? `?${params}` : ""}`
}

export function csvImportRequestBody(request: CsvImportRequest): string {
  return JSON.stringify({
    csvData: request.csvData, fileName: request.fileName, requestId: request.requestId,
    ...(supportsSubmittedRows(request.entity) ? { includeSubmittedRows: true } : {}),
    ...(request.sourceAdmissionId !== undefined ? { sourceAdmissionId: request.sourceAdmissionId } : {}),
    ...(request.reviewTaskId !== undefined ? { reviewTaskId: request.reviewTaskId } : {}),
    params: { companyId: request.companyId, currencyId: request.currencyId },
  })
}

export function parseCsvImportReceipt(value: unknown, request: CsvReceiptLookup): CsvImportReceipt {
  const row = value as Partial<CsvImportReceipt> | null
  if (!row || row.ok !== true || row.entity !== request.entity || row.requestId !== request.requestId ||
    typeof row.jobId !== "string" || !IMPORT_JOB_STATUSES.some(status => status === row.status) ||
    typeof row.errorsRedacted !== "boolean" || !Array.isArray(row.errors)) throw new Error("Import receipt does not match this submission")
  decimalId(row.jobId)
  for (const count of [row.totalRows, row.rowsImported, row.errorRows]) {
    if (!Number.isSafeInteger(count) || Number(count) < 0) throw new Error("Invalid import receipt counts")
  }
  for (const error of row.errors) {
    if (!error || typeof error.id !== "string" || error.jobId !== row.jobId || !Number.isSafeInteger(error.rowNumber) ||
      error.rowNumber < 0 || typeof error.errorMessage !== "string" ||
      (error.fieldName != null && typeof error.fieldName !== "string")) throw new Error("Invalid job-scoped import error")
    decimalId(error.id)
  }
  if (row.records !== undefined) {
    const scoped = supportsSubmittedRows(row.entity)
    const exact = scoped || row.entity === "sale_order"
    const statusAllowed = row.status === "success" || (exact && row.status === "partial")
    if (!statusAllowed || (!exact && !["account_move", "account_move_line"].includes(row.entity)) ||
      !Array.isArray(row.records) || row.records.length > Number(row.rowsImported) ||
      (exact && row.records.length !== row.rowsImported)) {
      throw new Error("Invalid import receipt records")
    }
    const rejected = new Set(row.errors.map(error => error.rowNumber))
    if (scoped && (typeof row.recordsCompanyId !== "string" ||
      decimalId(row.recordsCompanyId) !== request.companyId ||
      (row.status === "partial") !== (rejected.size > 0) || row.records.length === 0 ||
      rejected.size !== row.errorRows || row.records.length + rejected.size !== row.totalRows ||
      row.errors.some(error => error.rowNumber < 2 || error.rowNumber > Number(row.totalRows) + 1))) {
      throw new Error("Import records do not match this company and submission")
    }
    const recordIds = new Set<string>()
    const rowNumbers = new Set<number>()
    for (const record of row.records) {
      if (!record || typeof record.recordId !== "string" || !Number.isSafeInteger(record.rowNumber) ||
        record.rowNumber < 2 || record.rowNumber > Number(row.totalRows) + 1 ||
        (scoped && rejected.has(record.rowNumber)) ||
        recordIds.has(record.recordId) || rowNumbers.has(record.rowNumber)) {
        throw new Error("Invalid import receipt record")
      }
      recordIds.add(decimalId(record.recordId))
      rowNumbers.add(record.rowNumber)
    }
  }
  return row as CsvImportReceipt
}

/** A missing exact request can be submitted with the same ID. Other failures must stop the caller. */
export async function lookupCsvImportReceipt(
  request: CsvReceiptLookup,
  fetcher: (path: string, init?: RequestInit) => Promise<Response>,
  contentSha256: string,
): Promise<CsvImportReceipt | null> {
  if (!/^[a-f0-9]{64}$/.test(contentSha256)) throw new Error("Invalid import content hash")
  const response = await fetcher(`${csvImportRequestPath(request, true)}&contentSha256=${contentSha256}`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Import receipt lookup failed (${response.status})`)
  return parseCsvImportReceipt(await response.json(), request)
}

/** No fallback to an untracked reducer: an uncertain response must retain its request ID. */
export async function fetchCsvImportReceipt(
  request: CsvImportRequest, fetcher: (path: string, init?: RequestInit) => Promise<Response>, lookup = false,
): Promise<CsvImportReceipt> {
  const response = await fetcher(csvImportRequestPath(request, lookup), lookup ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: csvImportRequestBody(request),
  })
  if (!response.ok) {
    if (response.status === 503) throw new Error("Tracked CSV import is unavailable. The server and contracts must be updated before this file can be imported.")
    if (lookup && response.status === 404) throw new Error("This submission is not visible yet. Retry the same import request to recover its result.")
    const body = await response.json().catch(() => null) as { error?: unknown; message?: unknown } | null
    const message = body?.error ?? body?.message
    throw new Error(typeof message === "string" ? message : `Import request failed (${response.status})`)
  }
  return parseCsvImportReceipt(await response.json(), request)
}

const ORG_RESOURCES: Record<string, readonly string[]> = {
  uom_category: ["uoms"], uom: ["uoms"], product_category: ["product-categories", "products"],
  product: ["products"], product_variant: ["products"], warehouse: ["warehouses", "stock-locations"],
  stock_location: ["stock-locations"], stock_quant: ["stock-quants"], stock_production_lot: ["stock-production-lots"],
  hr_resource: ["hr-resources"], hr_department: ["hr-departments"], hr_job_position: ["job-positions"],
  hr_employee: ["hr-employees"], hr_contract: ["hr-contracts"], hr_leave_type: ["hr-leave-types"],
  hr_leave: ["hr-leave-requests"], hr_payroll_structure: ["hr-payroll-structures"], hr_salary_rule: ["hr-salary-rules"], hr_payslip: ["hr-payslips"],
  helpdesk_ticket: ["helpdesk-tickets", "helpdesk-teams", "helpdesk-stages", "helpdesk-slas"],
  helpdesk_team: ["helpdesk-tickets", "helpdesk-teams", "helpdesk-stages", "helpdesk-slas"],
  helpdesk_stage: ["helpdesk-tickets", "helpdesk-teams", "helpdesk-stages", "helpdesk-slas"],
  helpdesk_sla: ["helpdesk-tickets", "helpdesk-teams", "helpdesk-stages", "helpdesk-slas"],
  mrp_production: ["mrp-productions"], mrp_bom: ["mrp-boms", "mrp-bom-lines"],
  mrp_bom_line: ["mrp-boms", "mrp-bom-lines"], mrp_workcenter: ["mrp-workcenters"],
  project_project: ["projects"], project_task: ["tasks"],
  project_timesheet: ["timesheets", "timesheets-to-validate", "timesheets-unbilled", "project-timesheet-approvals", "project-margin-by-project", "resource-utilisation-by-employee"],
  knowledge_article_category: ["knowledge-articles", "knowledge-categories"], knowledge_article: ["knowledge-articles"],
  hr_expense: ["expenses"], hr_expense_sheet: ["expense-sheets"], report_template: ["report-templates"], analytics_metric: ["analytics-metrics"],
  account_account: ["account-accounts", "account-account-types", "account-groups"], account_move: ["account-moves", "account-move-lines"],
  account_move_line: ["account-moves", "account-move-lines"], account_tax: ["account-taxes", "account-tax-groups"],
  crossovered_budget: ["budgets", "budget-lines", "budget-posts"], crossovered_budget_lines: ["budgets", "budget-lines", "budget-posts"],
  account_analytic_account: ["analytic-accounts", "analytic-lines", "analytic-distribution-models"],
  sale_order: ["sale-orders", "sale-orders-to-approve"],
}
const COMPANY_RESOURCES: Record<string, readonly string[]> = {
  sale_order_line: ["sale-order-lines"], purchase_order: ["purchase-orders"], purchase_order_line: ["purchase-order-lines"],
  product_supplier_info: ["products"],
}

/** Match only affected resources in this submission's scope, including typed stdb query keys. */
export function csvImportInvalidatesQuery(key: readonly unknown[], request: CsvImportRequest): boolean {
  const typed = key[0] === "stdb" || key[0] === "typed-stdb"
  const offset = typed ? 1 : 0
  const resource = String(key[offset] ?? "")
  const scope = String(key[offset + 1] ?? "")
  if (typed && (scope !== request.organizationId || (key[3] === "company" && String(key[4]) !== request.companyId))) return false
  if (request.entity === "sale_order" && resource === "sale-order-custom-fields" && !typed) {
    return scope === request.organizationId && String(key[2]) === request.companyId
  }
  return (ORG_RESOURCES[request.entity]?.includes(resource) === true && scope === request.organizationId) ||
    (COMPANY_RESOURCES[request.entity]?.includes(resource) === true && (typed
      ? scope === request.organizationId
      : scope === (request.cacheCompanyId ?? request.companyId))) ||
    (resource === "import-jobs" && scope === request.organizationId)
}
