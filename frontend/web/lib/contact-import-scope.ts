import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { escapeCsvField } from "@lumiere/erp-shared/csv-import-transform"

type ContactSheet = ReturnType<typeof parseCsvText>

export function contactCompanyId(companyId: number | undefined): string {
  if (!companyId || !Number.isSafeInteger(companyId) || companyId <= 0) {
    throw new Error("Select an operating company before preparing contacts.")
  }
  return String(companyId)
}

// The native importer falls back to the organization's default when this column is absent.
export function bindContactCompany(sheet: ContactSheet, companyId: number): ContactSheet {
  const company = contactCompanyId(companyId)
  if (sheet.headers.includes("company_id")) return sheet
  return {
    headers: [...sheet.headers, "company_id"],
    rows: sheet.rows.map((row) => [...row, company]),
  }
}

export function contactCsv({ headers, rows }: ContactSheet): string {
  return [headers, ...rows].map((row) => row.map(escapeCsvField).join(",")).join("\n")
}

export function scopedContactCsv(csv: string, companyId: number, reviewed: boolean): string {
  const source = parseCsvText(csv)
  const bound = bindContactCompany(source, companyId)
  const index = bound.headers.indexOf("company_id")
  if (
    (reviewed && bound !== source) ||
    bound.headers.lastIndexOf("company_id") !== index ||
    bound.rows.some((row) => row.length !== bound.headers.length || row[index] !== String(companyId))
  )
    throw new Error("Each contact row must identify the selected operating company.")
  return bound === source ? csv : contactCsv(bound)
}
