"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorPo } from "@lumiere/api-client/response-error"
import { useErpSession } from "@lumiere/erp-session"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import {
  CANCEL_PURCHASE_ORDER_AFFECTS,
  CONFIRM_PURCHASE_ORDER_AFFECTS,
  CREATE_BILL_FROM_PURCHASE_ORDER_AFFECTS,
  RECEIVE_PO_LINE_AFFECTS,
  SEND_PURCHASE_ORDER_AFFECTS,
  WorkflowError,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  AddPurchaseOrderLineParams,
  CreatePurchaseOrderParams,
  UpdatePurchaseOrderLineParams,
  UpdatePurchaseOrderParams,
} from "@lumiere/stdb/types"
import { apiFetch, fetchQueryList, rqBigIntKey, type QueryRow } from "../../http"
import { mergeReducerParams } from "../params-merge-utils"
import {
  executePurchaseOrderCreation,
  keyedOperationU64,
  purchaseOrderStorageKey,
  toCreatePurchaseOrderOnceParams,
  type PurchaseOrderCreationResult,
} from "../purchasing-order-invocation"
import { invalidateQueryResources } from "../workflow"
import {
  ADD_PURCHASE_ORDER_LINE_DEFAULTS,
  type CreateBillFromPurchaseOrderInput,
} from "./shared"

async function purchaseOrderCommand(
  reducer: "send_purchase_order" | "confirm_purchase_order" | "cancel_purchase_order",
  orderId: bigint | number | string,
  fallback: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, { orderId: toScalarU64(orderId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const sendPurchaseOrderCommand = (orderId: bigint | number | string) =>
  purchaseOrderCommand("send_purchase_order", orderId, "Failed to send purchase order")
export const confirmPurchaseOrderCommand = (orderId: bigint | number | string) =>
  purchaseOrderCommand("confirm_purchase_order", orderId, "Failed to confirm purchase order")
export const cancelPurchaseOrderCommand = (orderId: bigint | number | string) =>
  purchaseOrderCommand("cancel_purchase_order", orderId, "Failed to cancel purchase order")

export async function receivePurchaseOrderLineCommand({
  lineId,
  qty,
  lotId,
}: {
  lineId: bigint | number | string
  qty: number
  lotId?: bigint | number | string | null
}): Promise<void> {
  const lotArg = lotId == null || lotId === "" ? null : toScalarU64(lotId)
  const { urlPath, init } = stdbBffCommandPost("receive_po_line", { lineId: toScalarU64(lineId), qty: qty, lotId: lotArg })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to receive purchase order line")
  }
}

/** Dispatch a receipt with the durable identity preserved by the caller. */
export async function receivePurchaseOrderLineOnceCommand(
  companyId: bigint,
  lineId: string,
  pending: import("../purchasing-receipt-invocation").PendingReceipt,
): Promise<void> {
  const r = await apiFetch("/api/operations/erp.receive_po_line_once", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyId: keyedOperationU64(companyId),
      lineId: keyedOperationU64(lineId),
      params: {
        operation_key: pending.operationKey,
        quantity: pending.quantity,
        lot_id: pending.lotId == null ? { none: [] } : { some: keyedOperationU64(pending.lotId) },
        expected_received: pending.expectedReceived,
        expected_move_id: pending.expectedMoveId == null ? { none: [] } : { some: keyedOperationU64(pending.expectedMoveId) },
        expected_picking_id: pending.expectedPickingId == null ? { none: [] } : { some: keyedOperationU64(pending.expectedPickingId) },
      },
    }),
  })
  if (!r.ok) {
    throw workflowErrorFromResponse(
      r.status,
      await r.text().catch(() => ""),
      "Failed to receive purchase order line",
    )
  }
}

/** The one `create_bill_from_purchase_order` invocation, shared by the mutation hook and the workflow action. */
export async function createBillFromPurchaseOrderCommand({
  orderId,
  params,
}: CreateBillFromPurchaseOrderInput): Promise<void> {
  const u64 = (v: bigint | number | string) => (typeof v === "bigint" ? v : BigInt(String(v)))
  const encodedParams = stdbParamsToJson(
    {
      journalId: params.journalId,
      defaultExpenseAccountId: params.defaultExpenseAccountId,
      invoiceDate: params.invoiceDate,
      expenseLine: stdbParamsToJson(
        params.expenseLine as object,
        "AddAccountMoveLineParams",
      ),
      payableLine: stdbParamsToJson(params.payableLine as object, "AddAccountMoveLineParams"),
    } as object,
    "CreateBillFromPurchaseOrderParams",
  )
  const { urlPath, init } = stdbBffCommandPost("create_bill_from_purchase_order", { purchaseOrderId: u64(orderId), params: encodedParams })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create bill from purchase order")
  }
}

export function useCreatePurchaseOrder(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const { identity } = useErpSession()
  const scopedCompanyId = options?.companyId
  return useMutation<PurchaseOrderCreationResult, Error, CreatePurchaseOrderParams>({
    mutationFn: async (params) => {
      if (scopedCompanyId == null || scopedCompanyId <= 0n) throw new WorkflowError("validation", "companyId is required to create a purchase order")
      const actorHex = identity?.replace(/^0x/i, "").toLowerCase() ?? ""
      const scope = { organizationId, companyId: scopedCompanyId, actorHex }
      if (typeof window === "undefined" || typeof navigator === "undefined" || !navigator.locks) {
        throw new WorkflowError("validation", "This browser cannot safely coordinate purchase order retries")
      }
      const payload = toCreatePurchaseOrderOnceParams(params)
      const read = (operationKey: string) => {
        const query = new URLSearchParams({ companyId: scopedCompanyId.toString(), operationKey })
        return fetchQueryList(`/api/query/purchase-order-creations?${query}`, "Cannot read canonical purchase order creation")
      }
      let result: PurchaseOrderCreationResult | undefined
      await navigator.locks.request(purchaseOrderStorageKey(scope), async () => {
        result = await executePurchaseOrderCreation(scope, payload, window.localStorage, {
          makeKey: () => crypto.randomUUID(),
          read,
          dispatch: async (pending) => {
            const response = await apiFetch("/api/operations/erp.create_purchase_order_once", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                companyId: keyedOperationU64(scopedCompanyId),
                params: { operation_key: pending.operationKey, ...pending.payload },
              }),
            })
            if (!response.ok) throw workflowErrorFromResponse(response.status, await response.text().catch(() => ""), "Failed to create purchase order")
          },
        })
      })
      if (!result) throw new WorkflowError("server_failure", "Purchase order creation did not complete")
      return result
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
  })
}

export function useSendPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: sendPurchaseOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SEND_PURCHASE_ORDER_AFFECTS),
  })
}

export function useConfirmPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: confirmPurchaseOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CONFIRM_PURCHASE_ORDER_AFFECTS),
  })
}

export function useCancelPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: cancelPurchaseOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CANCEL_PURCHASE_ORDER_AFFECTS),
  })
}

export function useAddPurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      orderId,
      params,
    }: {
      orderId: bigint | number | string
      params: Partial<AddPurchaseOrderLineParams>
    }) => {
      const { urlPath, init } = stdbBffCommandPost("add_purchase_order_line", {
        orderId: toScalarU64(orderId),
        params: stdbParamsToJson(
          mergeReducerParams(ADD_PURCHASE_ORDER_LINE_DEFAULTS, params as QueryRow) as object,
          "AddPurchaseOrderLineParams",
        ),
      })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add purchase order line")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useRemovePurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (lineId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("remove_purchase_order_line", { lineId: toScalarU64(lineId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to remove purchase order line")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useReceivePurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: receivePurchaseOrderLineCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, RECEIVE_PO_LINE_AFFECTS),
  })
}

export function useInvoicePurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      lineId,
      qty,
    }: {
      lineId: bigint | number | string
      qty: number
    }) => {
      const { urlPath, init } = stdbBffCommandPost("invoice_po_line", { lineId: toScalarU64(lineId), qty: qty })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to invoice purchase order line")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useComputePurchaseOrderTotals(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("compute_purchase_order_totals", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to compute purchase order totals")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useComputePurchaseOrderLineTotals(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("compute_purchase_order_line_totals", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to compute purchase order line totals")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useUpdatePurchaseOrder(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { orderId: ScalarId; params: Partial<UpdatePurchaseOrderParams> }
  >({
    mutationFn: async ({ orderId, params }) => {
      const scoped = withCompanyScope(params as QueryRow, companyId)
      const cid =
        companyId != null
          ? Number(companyId)
          : scoped.companyId != null
            ? Number(scoped.companyId)
            : undefined
      if (cid == null || !Number.isFinite(cid)) {
        throw new Error("companyId is required to update purchase order")
      }
      const { companyId: _drop, ...payload } = scoped
      const { urlPath, init } = stdbBffCommandPost("update_purchase_order", { companyId: BigInt(cid), orderId: toScalarU64(orderId), params: stdbParamsToJson(payload as object, "UpdatePurchaseOrderParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update purchase order")
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
  })
}

export function useLockPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (orderId) => {
      const { urlPath, init } = stdbBffCommandPost("lock_purchase_order", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to lock purchase order")
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
  })
}

export function useUnlockPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (orderId) => {
      const { urlPath, init } = stdbBffCommandPost("unlock_purchase_order", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to unlock purchase order")
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
  })
}

export function useUpdatePurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { lineId: ScalarId; params: Partial<UpdatePurchaseOrderLineParams> }>({
    mutationFn: async ({ lineId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_purchase_order_line", { lineId: toScalarU64(lineId), params: stdbParamsToJson(params as object, "UpdatePurchaseOrderLineParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update purchase order line")
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

export function useCreateBillFromPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateBillFromPurchaseOrderInput>({
    mutationFn: createBillFromPurchaseOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CREATE_BILL_FROM_PURCHASE_ORDER_AFFECTS),
  })
}

export function useUpdatePoReceiptStatus(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost("update_po_receipt_status", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] })
    },
  })
}

export function useUpdatePoInvoiceStatus(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost("update_po_invoice_status", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["purchase-orders", rqBigIntKey(organizationId)] })
    },
  })
}
