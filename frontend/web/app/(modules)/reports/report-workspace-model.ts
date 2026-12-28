import { reportState } from "@lumiere/erp-shared/state-registry"
import {
  entityEnumTag,
  entityScalarText,
  formatEntityReference,
} from "@lumiere/ui/lib/entity-row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"

export const REPORT_CHOICES = [
  "trialBalance",
  "profitAndLoss",
  "balanceSheet",
  "cashFlow",
  "agedReceivable",
  "agedPayable",
] as const

export type ReportChoice = (typeof REPORT_CHOICES)[number]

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
  reportData?: unknown
  report_data?: unknown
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

export type AgingReportKind = "receivable" | "payable"

export function agingKindForReportType(reportType: unknown): AgingReportKind | null {
  switch (reportTag(reportType)) {
    case "agedreceivable":
      return "receivable"
    case "agedpayable":
      return "payable"
    default:
      return null
  }
}

export interface AgingPartnerRow {
  readonly partnerId: string
  readonly partnerName: string | null
  readonly current: number
  readonly d1_30: number
  readonly d31_60: number
  readonly d61_90: number
  readonly d90Plus: number
  readonly total: number
}

export interface AgingReportData {
  readonly kind: AgingReportKind
  readonly partners: AgingPartnerRow[]
  readonly totals: {
    readonly current: number
    readonly d1_30: number
    readonly d31_60: number
    readonly d61_90: number
    readonly d90Plus: number
    readonly total: number
  }
}

function finiteAmount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

interface RawAgingPartnerRow {
  partner_id?: unknown
  partnerId?: unknown
  partner_name?: unknown
  partnerName?: unknown
  current?: unknown
  d1_30?: unknown
  d31_60?: unknown
  d61_90?: unknown
  d90_plus?: unknown
  d90Plus?: unknown
  total?: unknown
}

export function parseAgingReportData(report: ReportRow): AgingReportData | null {
  const kindFromType = agingKindForReportType(report.reportType)
  const raw = entityScalarText(report.reportData ?? report.report_data)
  if (!raw) {
    return kindFromType
      ? {
          kind: kindFromType,
          partners: [],
          totals: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90Plus: 0, total: 0 },
        }
      : null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null
  const extra = (parsed as { extra?: unknown }).extra
  if (!extra || typeof extra !== "object") {
    return kindFromType
      ? {
          kind: kindFromType,
          partners: [],
          totals: { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90Plus: 0, total: 0 },
        }
      : null
  }
  const extraObj = extra as { aging?: unknown; partners?: unknown }
  const kind: AgingReportKind | null =
    extraObj.aging === "receivable"
      ? "receivable"
      : extraObj.aging === "payable"
        ? "payable"
        : kindFromType
  if (!kind) return null

  const rawPartners = Array.isArray(extraObj.partners) ? extraObj.partners : []
  const partners: AgingPartnerRow[] = []
  let current = 0
  let d1_30 = 0
  let d31_60 = 0
  let d61_90 = 0
  let d90Plus = 0
  let total = 0

  for (const item of rawPartners) {
    if (!item || typeof item !== "object") continue
    const row = item as RawAgingPartnerRow
    const partnerIdRaw = row.partner_id ?? row.partnerId
    if (partnerIdRaw == null) continue
    const partnerId = String(partnerIdRaw)
    const partnerNameRaw = row.partner_name ?? row.partnerName
    const partnerName =
      typeof partnerNameRaw === "string" && partnerNameRaw.trim() !== ""
        ? partnerNameRaw.trim()
        : null
    const c = finiteAmount(row.current)
    const b1 = finiteAmount(row.d1_30)
    const b2 = finiteAmount(row.d31_60)
    const b3 = finiteAmount(row.d61_90)
    const b4 = finiteAmount(row.d90_plus ?? row.d90Plus)
    const t = typeof row.total === "number" && Number.isFinite(row.total) ? row.total : c + b1 + b2 + b3 + b4
    partners.push({
      partnerId,
      partnerName,
      current: c,
      d1_30: b1,
      d31_60: b2,
      d61_90: b3,
      d90Plus: b4,
      total: t,
    })
    current += c
    d1_30 += b1
    d31_60 += b2
    d61_90 += b3
    d90Plus += b4
    total += t
  }

  return {
    kind,
    partners,
    totals: { current, d1_30, d31_60, d61_90, d90Plus, total },
  }
}
