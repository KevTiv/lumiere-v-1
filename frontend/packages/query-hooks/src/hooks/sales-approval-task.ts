import { humanTaskStatus } from "@lumiere/erp-shared/state-registry"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { approvalRecordId, approvalSubject } from "./approval-controls"
import type { HumanTaskRow } from "./approvals"
import { AmbiguousOperationEffectError, type CanonicalRecordRef } from "./operation-effect"

type Scope = { organizationId: bigint; companyId: bigint }

export interface SalesApprovalTaskRef extends CanonicalRecordRef {
  readonly resource: "workflow-human-tasks"
  readonly href: string
  readonly row: HumanTaskRow
}

export type SaleOrderApprovalTaskRef = SalesApprovalTaskRef

export function resolveSaleOrderApprovalTask(
  rows: readonly HumanTaskRow[],
  scope: Scope,
  orderId: bigint,
): SaleOrderApprovalTaskRef | null {
  return resolveSalesApprovalTask(rows, scope, "sale_order", orderId)
}

/** A task for a payment and a task for an order can have identical numeric subject IDs. */
export function resolveSalesApprovalTask(
  rows: readonly HumanTaskRow[],
  scope: Scope,
  model: "sale_order" | "account_payment",
  recordId: bigint,
): SalesApprovalTaskRef | null {
  const matches = rows.filter((row) => {
    const status = humanTaskStatus.id(row.status)
    const subject = approvalSubject(row)
    return (
      (status === "Open" || status === "Claimed") &&
      subject?.model === model &&
      subject.id === String(recordId) &&
      approvalRecordId(row.organizationId, row.organization_id) === scope.organizationId &&
      approvalRecordId(row.companyId, row.company_id) === scope.companyId
    )
  })
  if (matches.length > 1) {
    throw new AmbiguousOperationEffectError(
      `Expected one active approval task for ${model} ${recordId}, found ${matches.length}`,
    )
  }
  const row = matches[0]
  if (!row) return null
  const id = parseRecordId(row.id)
  if (id == null || id === 0n) throw new Error("Sales approval task has no canonical ID")
  return {
    resource: "workflow-human-tasks",
    id: id.toString(),
    href: `/approvals?taskId=${id}&taskCompany=${scope.companyId}`,
    row,
  }
}
