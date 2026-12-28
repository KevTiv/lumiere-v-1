"use client"

import { useMemo } from "react"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { LowStockPanel } from "../ai-harness/low-stock-panel"

export interface AiLowStockPanelProps {
  organizationId: bigint
  operatingCompanyId?: bigint | number | null
  companies?: EntityRow[]
}

/**
 * Self-contained Low Stock AI review panel for the Inventory workspace.
 * Fetches organization companies automatically when `companies` is omitted
 * and defaults the scan scope to `operatingCompanyId`.
 */
export function AiLowStockPanel({
  organizationId,
  operatingCompanyId,
  companies,
}: AiLowStockPanelProps) {
  const orgNum = Number(organizationId)
  const shouldFetchCompanies = companies === undefined && Number.isFinite(orgNum) && orgNum > 0
  const { data: fetchedCompanies = [] } = useCompanies(orgNum, shouldFetchCompanies)

  const resolvedCompanies = useMemo<EntityRow[]>(
    () =>
      companies ??
      fetchedCompanies.map((row) => ({
        id: row.id,
        name: row.name,
      })),
    [companies, fetchedCompanies],
  )

  const defaultCompanyId =
    operatingCompanyId != null && Number(operatingCompanyId) > 0
      ? Number(operatingCompanyId)
      : undefined

  return (
    <LowStockPanel
      organizationId={organizationId}
      companies={resolvedCompanies}
      defaultCompanyId={defaultCompanyId}
    />
  )
}
