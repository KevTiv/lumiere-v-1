import { z } from "zod"
import {
  manufacturingOrderRecordPageHref,
  moduleTabHref,
  projectRecordPageHref,
} from "@lumiere/erp-shared/record-links"
import {
  supportsSubmittedRows,
  type CsvImportReceipt,
  type SubmittedRowEntity,
} from "@lumiere/query-hooks/hooks/csv-import-request"
import type { ImportJobRow } from "@lumiere/query-hooks/hooks/import-jobs"

type Destination = {
  module: "manufacturing" | "projects" | "hr"
  href: (id: string) => string
}

function tab(module: Destination["module"], tabId: string): Destination {
  return { module, href: id => moduleTabHref(module, tabId, { id }) }
}

export const submittedImportDestinations: Record<SubmittedRowEntity, Destination> = {
  mrp_production: { module: "manufacturing", href: manufacturingOrderRecordPageHref },
  mrp_bom: tab("manufacturing", "boms"),
  mrp_workcenter: tab("manufacturing", "workcenters"),
  project_project: { module: "projects", href: projectRecordPageHref },
  project_task: tab("projects", "tasks"),
  project_timesheet: tab("projects", "timesheets"),
  hr_contract: tab("hr", "contracts"),
  hr_leave: tab("hr", "leaves"),
  hr_payslip: tab("hr", "payslips"),
}

export function submittedImportTarget(job: ImportJobRow) {
  const entity = job.tableName ?? job.table_name ?? ""
  if (!supportsSubmittedRows(entity) || !["success", "partial"].includes(job.status ?? "") ||
    !(job.importedRows ?? job.imported_rows)) return null
  return { entity, ...submittedImportDestinations[entity] }
}

const trackedRequest = z.object({
  correlation_version: z.literal(1),
  company_id: z.number().safe().positive(),
  request_id: z.string().regex(/^[a-f0-9]{32}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

/** A page reload may read a receipt only from the original tracked request in this company. */
export function submittedImportLookup(job: ImportJobRow, companyId: number) {
  const target = submittedImportTarget(job)
  if (!target || !job.metadata) return null
  try {
    const metadata = trackedRequest.parse(JSON.parse(job.metadata))
    if (metadata.company_id !== companyId) return null
    return {
      request: { entity: target.entity, requestId: metadata.request_id, companyId: String(companyId) },
      hash: metadata.sha256,
    }
  } catch {
    return null
  }
}

/** Only use the parsed, field-projected receipt for the job still shown on screen. */
export function submittedImportRecords(job: ImportJobRow, companyId: number, receipt?: CsvImportReceipt | null) {
  const target = submittedImportTarget(job)
  if (!target || !receipt?.records?.length || receipt.recordsCompanyId !== String(companyId) ||
    receipt.jobId !== job.id || target.entity !== receipt.entity || receipt.status !== job.status ||
    receipt.totalRows !== (job.totalRows ?? job.total_rows) ||
    receipt.errorRows !== (job.errorRows ?? job.error_rows) ||
    receipt.rowsImported !== (job.importedRows ?? job.imported_rows) ||
    receipt.rowsImported !== receipt.records.length ||
    (job.metadata != null && submittedImportLookup(job, companyId)?.request.requestId !== receipt.requestId)) return []
  return receipt.records
}
