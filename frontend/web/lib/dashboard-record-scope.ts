import { parseStrictU64 } from "@lumiere/erp-shared/u64"

export interface DashboardRecordScope {
  organizationId: string
  companyId: string
}

interface DashboardScopeRow {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
}

export function dashboardRecordIdInCompany(
  row: DashboardScopeRow,
  scope: DashboardRecordScope,
): string | null {
  const id = parseStrictU64(row.id)
  const organizationId = parseStrictU64(
    row.organizationId ?? row.organization_id,
  )
  if (
    id == null ||
    id === 0n ||
    String(row.id) !== id.toString() ||
    organizationId?.toString() !== scope.organizationId
  )
    return null

  const hasCompany = Object.hasOwn(row, "companyId")
  const hasLegacyCompany = Object.hasOwn(row, "company_id")
  if (!hasCompany && !hasLegacyCompany) return null

  const rawCompany = hasCompany ? row.companyId : row.company_id
  const companyId = parseStrictU64(rawCompany)?.toString()
  if (hasCompany && hasLegacyCompany) {
    const legacyCompanyId = parseStrictU64(row.company_id)?.toString()
    if (
      (rawCompany === null) !== (row.company_id === null) ||
      companyId !== legacyCompanyId
    )
      return null
  }
  return rawCompany === null || companyId === scope.companyId
    ? id.toString()
    : null
}

export function dashboardUsesWidget(
  dashboard: { widgetIds?: unknown; widget_ids?: unknown },
  widgetId: string,
): boolean {
  const widgetIds = dashboard.widgetIds ?? dashboard.widget_ids
  return (
    Array.isArray(widgetIds) &&
    widgetIds.some((id) => parseStrictU64(id)?.toString() === widgetId)
  )
}
