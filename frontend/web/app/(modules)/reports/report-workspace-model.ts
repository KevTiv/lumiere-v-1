import { reportState } from "@lumiere/erp-shared/state-registry"
import {
  entityEnumTag,
  entityScalarText,
  formatEntityReference,
} from "@lumiere/ui/lib/entity-row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"

export type ReportContextProjection = {
  dateFrom?: unknown
  date_from?: unknown
  dateTo?: unknown
  date_to?: unknown
  targetMove?: unknown
  target_move?: unknown
}

/** Fields consumed by the report workspace; absent projections stay unknown. */
export type ReportRow = ReportContextProjection & {
  id?: unknown
  name?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
  state?: unknown
  reportType?: unknown
  createDate?: unknown
  currencyId?: unknown
  resultCurrencyId?: unknown
  comparisonMode?: unknown
}

export function reportTag(value: unknown): string {
  return (entityEnumTag(value) ?? "").replaceAll(/[_-]/g, "").toLowerCase()
}

export function vatReportDates(
  from: string,
  to: string,
  period?: { dateFrom: string; dateTo: string },
) {
  return {
    dateFrom: period?.dateFrom ?? `${from}T00:00:00.000000Z`,
    dateTo: period?.dateTo ?? `${to}T23:59:59.999999Z`,
  }
}

type VatBoxes = {
  box_01_taxable_supplies?: unknown
  box_02_vat_due_on_sales?: unknown
  box_04_vat_deductible?: unknown
  box_71_vat_payable?: unknown
  box_72_vat_refundable?: unknown
}

export function vatReportColumns(raw: unknown) {
  let boxes: VatBoxes = {}
  const data = entityScalarText(raw)
  if (data) {
    try {
      boxes = JSON.parse(data)?.boxes ?? {}
    } catch {
      // Unavailable report evidence must not appear as a zero liability.
    }
  }
  const amount = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null
  const salesTax = amount(boxes.box_02_vat_due_on_sales)
  const deductible = amount(boxes.box_04_vat_deductible)
  const payable = amount(boxes.box_71_vat_payable)
  const refundable = amount(boxes.box_72_vat_refundable)
  const netVat =
    payable != null && refundable != null
      ? payable - refundable
      : salesTax != null && deductible != null
        ? salesTax - deductible
        : payable
  return {
    box01TaxableSupplies: amount(boxes.box_01_taxable_supplies),
    box02VatDue: salesTax,
    netVat,
  }
}

export function scopedReports<Row extends ReportRow>(rows: readonly Row[], organizationId: bigint, companyId: bigint | undefined): Row[] {
  if (!companyId) return []
  return rows.filter((row) => parseStrictU64(row.organizationId ?? row.organization_id) === organizationId && parseStrictU64(row.companyId ?? row.company_id) === companyId)
}

export function selectedReport<Row extends ReportRow>(rows: readonly Row[], id: string | null): Row | null {
  const exact = parseStrictU64(id)
  if (!exact || exact <= 0n) return null
  const matches = rows.filter((row) => parseStrictU64(row.id) === exact)
  return matches.length === 1 ? matches[0]! : null
}

export { reportWorkspaceHref } from "@lumiere/erp-shared/record-links"

export function reportAccountingBasis(report: ReportContextProjection): "posted" | "all" | null {
  const basis = entityEnumTag(report.targetMove ?? report.target_move)?.toLowerCase()
  return basis === "posted" || basis === "all" ? basis : null
}

export function reportBasisKey(report: ReportContextProjection) {
  switch (reportAccountingBasis(report)) {
    case "posted": return "reports.workspace.posted"
    case "all": return "reports.workspace.allEntries"
    default: return "reports.workspace.unknown"
  }
}

export function reportPeriodBounds(report: ReportContextProjection) {
  return {
    from: stbTimestampMicros(report.dateFrom ?? report.date_from),
    to: stbTimestampMicros(report.dateTo ?? report.date_to),
  }
}

function formatReportDate(micros: bigint | null, locale: string): string | null {
  if (micros == null) return null
  const date = new Date(Number(micros / 1000n))
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" })
    : null
}

export function reportPeriod(report: ReportContextProjection, locale: string): string | null {
  const { from, to } = reportPeriodBounds(report)
  if (from !== null && to !== null && from > to) return null
  const start = formatReportDate(from, locale)
  const end = formatReportDate(to, locale)
  return start || end ? `${start ?? "—"} – ${end ?? "—"}` : null
}

/** Keep lowercase keys for saved filters and period-close URLs. */
export function reportStateValue(value: unknown) {
  return reportState.id(value)?.toLowerCase() ?? ""
}

export function reportCanDownload(row: ReportRow): boolean {
  const state = reportState.id(row.state)
  return state === "Generated" || state === "Exported"
}

export function reportCanChange(row: ReportRow): boolean {
  const state = reportState.id(row.state)
  return state !== undefined && state !== "Archived"
}

/** A readable name or exact record identifier; malformed values remain unavailable. */
export function reportDisplayName(row: ReportRow, missing: string): string {
  return formatEntityReference(row.id, {
    label: entityScalarText(row.name),
    missing,
  })
}
