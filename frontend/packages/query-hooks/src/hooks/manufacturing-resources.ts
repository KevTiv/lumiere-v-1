import type { QueryClient } from "@tanstack/react-query"

import { rqBigIntKey } from "../http"
import { invalidateResourceQueries } from "../subscription-query"

export const manufacturingResources = {
  start: ["mrp-productions"],
  consume: ["mrp-productions", "stock-moves", "stock-quants"],
  produce: ["mrp-productions"],
  finish: [
    "mrp-productions",
    "stock-moves",
    "stock-quants",
    "mrp-production-costs",
    "mrp-productivity-costs",
    "account-moves",
    "account-move-lines",
  ],
  workorder: ["mrp-workorders", "mrp-workcenters", "mrp-productions"],
} as const

/** Keep subscription invalidation and await the organization-scoped readback queries. */
export async function refreshResources(
  qc: QueryClient,
  organizationId: bigint,
  action: keyof typeof manufacturingResources,
): Promise<void> {
  const resources = manufacturingResources[action]
  invalidateResourceQueries(qc, organizationId, resources)
  const orgKey = rqBigIntKey(organizationId)
  await Promise.all(
    resources.map((resource) => qc.invalidateQueries({ queryKey: [resource, orgKey] })),
  )
}
