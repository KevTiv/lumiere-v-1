import { moduleTabHref, workspaceQueueRoutes } from "@lumiere/erp-shared/record-links"

export type HrOperationsQueueKey = "leavesToApprove" | "payslipsToExport"

export interface HrOperationsNavOptions {
  /** When true (default), leave approval opens the dedicated `leave-review` queue tab. */
  canApproveLeave?: boolean
}

/**
 * Resolves the destination HR module URL for interactive Operations work-queue cards.
 * - `leavesToApprove`: opens `leave-review` (all pending `Confirm` + `ValidatedOne` requests)
 *   when the user can approve leave, or falls back to `leaves` filtered to `state:Confirm`.
 * - `payslipsToExport`: opens `payslips` filtered to `state:Verify` (approved-for-export payslips).
 */
export function hrOperationsQueueHref(
  queue: HrOperationsQueueKey,
  options: HrOperationsNavOptions = {},
): string {
  if (queue === "leavesToApprove") {
    if (options.canApproveLeave === false) {
      return moduleTabHref("hr", "leaves", { state: "Confirm" })
    }
    return workspaceQueueRoutes.leaveReview.href
  }
  return moduleTabHref("hr", "payslips", { state: "Verify" })
}
