import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { variantTag } from "@lumiere/erp-workflows"
import type { WorkspaceQueue } from "@lumiere/erp-shared/record-links"

export type ReviewRow = {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
  status?: unknown
}

const reviewResources = {
  proposalReview: "proposals",
  timesheetReview: "timesheets-to-validate",
  leaveReview: "leaves-to-approve",
} as const satisfies Partial<Record<WorkspaceQueue, string>>
export type ReviewResource =
  | (typeof reviewResources)[keyof typeof reviewResources]
  | "project-integration-intents"
  | "project-timesheet-approvals"

export function reviewResource(key: WorkspaceQueue): ReviewResource | undefined {
  return key in reviewResources ? reviewResources[key as keyof typeof reviewResources] : undefined
}

/** Never interpret missing scope, redacted review status or duplicate IDs as
 * a reliable count. Other companies' records are excluded before inspection. */
export function companyReviewRows<Row extends ReviewRow>(
  resource: ReviewResource,
  source: readonly Row[],
  organizationId: bigint,
  companyId: bigint,
): Row[] | undefined {
  if (!organizationId || !companyId) return undefined

  const rows: Row[] = []
  const ids = new Set<bigint>()
  for (const row of source) {
    const org = parseStrictU64(row.organizationId ?? row.organization_id)
    const company = parseStrictU64(row.companyId ?? row.company_id)
    if (!org || !company) return undefined
    if (org !== organizationId || company !== companyId) continue
    const id = parseStrictU64(row.id)
    if (!id || ids.has(id)) return undefined
    ids.add(id)
    // Other resources include every row returned by the corresponding read.
    if (resource === "proposals") {
      const status = variantTag(row.status).toLowerCase()
      if (!status) return undefined
      if (status !== "review") continue
    }
    rows.push(row)
  }
  return rows
}
