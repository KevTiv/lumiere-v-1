import { humanTaskStatus } from "@lumiere/erp-shared/state-registry"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { HumanTaskRow } from "./approvals"
import { AmbiguousOperationEffectError, type CanonicalRecordRef } from "./operation-effect"

type Scope = { organizationId: bigint; companyId: bigint }

function subjectModel(row: HumanTaskRow): string {
  return String(row.subjectModel ?? row.subject_model ?? row.summary?.subjectModel ?? row.model ?? "")
}

function subjectId(row: HumanTaskRow): bigint | null {
  return parseStrictU64(
    row.subjectId ?? row.subject_id ?? row.summary?.subjectId ?? row.resId ?? row.res_id,
  ) ?? null
}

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
    return (
      (status === "Open" || status === "Claimed") &&
      subjectModel(row) === model &&
      subjectId(row) === recordId &&
      parseStrictU64(row.organizationId ?? row.organization_id) === scope.organizationId &&
      parseStrictU64(row.companyId ?? row.company_id) === scope.companyId
    )
  })
  if (matches.length > 1) {
    throw new AmbiguousOperationEffectError(
      `Expected one active approval task for ${model} ${recordId}, found ${matches.length}`,
    )
  }
  const row = matches[0]
  if (!row) return null
  const id = parseStrictU64(row.id)
  if (id == null || id === 0n) throw new Error("Sales approval task has no canonical ID")
  return {
    resource: "workflow-human-tasks",
    id: id.toString(),
    href: `/approvals?taskId=${encodeURIComponent(id.toString())}`,
    row,
  }
}
