"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch, fetchQueryList } from "@lumiere/query-hooks/http"
import { resolveSalesApprovalTask } from "@lumiere/query-hooks/hooks/sales-approval-task"
import type { HumanTaskRow } from "@lumiere/query-hooks/hooks/approvals"
import { fetchAiActionDraftPayload } from "@lumiere/query-hooks/hooks/ai-action-drafts"
import { invalidateQueryResources } from "@lumiere/query-hooks/hooks/workflow"
import { recordId, submitSalesStep } from "../../lib/sales-commands"
import { readSalesProgress, reviewCombinedOrders, type SalesProgress, type ReadRecord } from "../../lib/sales-continuation"
import { SalesContinuationView } from "../../components/sales-continuation-view"

export default function SalesContinuation({ organizationId, companyId, draftId }: {
  organizationId: number; companyId: number; draftId: number
}) {
  const { checkPermission, permissionsReady } = useRBAC()
  const qc = useQueryClient()
  const scope = { organizationId: BigInt(organizationId), companyId: BigInt(companyId) }
  const readRecord: ReadRecord = async (resource, id, sequence, refundSequence = 1) => {
    const path = resource === "collections" || resource === "returns" || resource === "refunds"
      ? `/api/accounting/reviewed-sales/${companyId}/${id}/${resource}/${sequence}` +
        (resource === "refunds" ? `?refundSequence=${refundSequence}` : "")
      : resource === "sales-invoice-results"
      ? `/api/accounting/sales-invoice-results/${companyId}/${id}/${sequence}`
      : resource === "sales-payment-results"
      ? `/api/accounting/sales-payment-results/${companyId}/${id}?sequence=${sequence}`
      : `/api/authoritative/${resource}/${id}?companyId=${companyId}&includeRelations=${resource !== "account-moves"}`
    const response = await apiFetch(path, { cache: "no-store" })
    if (!response.ok) throw new Error("Could not verify the linked records. Check company and record access.")
    return response.json()
  }
  async function read(): Promise<SalesProgress> {
    const draft = await fetchAiActionDraftPayload(organizationId, companyId, draftId)
    const progress = await readSalesProgress(scope, draft, readRecord)
    if (!["confirm", "postPayment", "postRefund", "approval"].includes(progress.stage) &&
        !(progress.stage === "bank" && progress.paymentId)) return progress
    // A native gate can create a task while leaving the document in its original state.
    const tasks = await fetchQueryList("/api/query/workflow-human-tasks-inbox", "Could not check pending approvals.")
      .catch((error: unknown) => {
        // Users without inbox access still go through the native approval gate.
        if (error instanceof Error && Reflect.get(error, "status") === 403) return []
        throw error
      })
    const task = progress.paymentId
      ? resolveSalesApprovalTask(tasks as HumanTaskRow[], scope, "account_payment", recordId(progress.paymentId))
      : resolveSalesApprovalTask(tasks as HumanTaskRow[], scope, "sale_order", progress.orderId)
    return task ? { ...progress, stage: "approval", approvalHref: task.href } : progress
  }
  return <SalesContinuationView
    permitted={(resource, action) => Boolean(permissionsReady) && checkPermission(resource, action).allowed}
    read={read}
    previewOrders={(step, input) => reviewCombinedOrders(scope, step, input, readRecord)}
    write={async (step, values) => {
      try {
        await submitSalesStep(scope.companyId, step, values)
      } finally {
        void invalidateQueryResources(qc, scope.organizationId, [
          "sale-orders", "sale-order-lines", "stock-pickings", "stock-moves", "stock-quants",
          "account-moves", "account-move-lines", "account-payments", "human-tasks", "return-orders", "return-order-lines", "bank-statements", "bank-statement-lines",
        ])
      }
    }}
  />
}
