import { useMemo } from "react"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { companyReviewRows, type ReviewResource, type ReviewRow } from "./company-review-queue"

/** A stale collection cannot drive a review action or its dashboard count. */
export function useCompanyReviewQueue<Row extends ReviewRow>(
  resource: ReviewResource,
  read: { rows: readonly Row[]; state: ModuleDataState },
  organizationId: bigint,
  companyId: bigint,
): { rows: Row[]; state: ModuleDataState } {
  const { rows, state } = read
  const scoped = useMemo(
    () =>
      state.status === "ready" ? companyReviewRows(resource, rows, organizationId, companyId) : undefined,
    [resource, rows, organizationId, companyId, state.status],
  )
  if (state.status === "partial") return { rows: [], state: { status: "error", onRetry: state.onRetry } }
  if (state.status !== "ready") return { rows: [], state }
  if (!organizationId || !companyId) return { rows: [], state: { status: "loading" } }
  return scoped ? { rows: scoped, state } : { rows: [], state: { status: "error" } }
}
