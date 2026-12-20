"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64 } from "@lumiere/erp-shared/u64"
import {
  ACCEPT_SALE_ORDER_QUOTATION_AFFECTS,
  CANCEL_SALE_ORDER_AFFECTS,
  COMPUTE_SALE_ORDER_TOTALS_AFFECTS,
  CONFIRM_SALE_ORDER_AFFECTS,
  CREATE_INVOICE_FROM_SALE_ORDER_AFFECTS,
  SALE_ORDER_LINE_AFFECTS,
  SALE_ORDER_LOCK_AFFECTS,
  SEND_SALE_ORDER_QUOTATION_AFFECTS,
  UPDATE_SALE_ORDER_AFFECTS,
  WorkflowError,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  CreateSaleOrderLineParams,
  CreateSaleOrderParams,
  UpdateSaleOrderParams,
} from "@lumiere/stdb/types"
import { apiFetch, rqBigIntKey, type QueryRow } from "../../http"
import { useRecordCreationTransport } from "../record-creation-http"
import { finalizeUpdateSaleOrderParams } from "../sales-params-merge"
import { invalidateQueryResources } from "../workflow"

async function salesReducerError(r: Response, fallback: string): Promise<Error> {
  const body = await r.text().catch(() => "")
  return new Error(body || fallback)
}

export interface AcceptSaleOrderQuotationCommandInput {
  orderId: bigint | number | string
  signedBy: string
  signature?: string | null
}

export interface UpdateSaleOrderCommandInput {
  orderId: bigint | number | string
  params: Partial<UpdateSaleOrderParams>
}

export interface CreateSaleOrderLineCommandInput {
  orderId: bigint | number | string
  params: CreateSaleOrderLineParams
}

export interface UpdateSaleOrderLineCommandInput {
  lineId: bigint | number | string
  params: QueryRow
}

type CreateInvoiceFromSaleOrderInput = {
  orderId: bigint | number | string
  params: import("@lumiere/stdb/types").CreateInvoiceFromSaleOrderParams
}

export function useCreateSaleOrder(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  const create = useRecordCreationTransport(organizationId, companyId, "sale_order")
  return useMutation<{ orderId?: string }, Error, CreateSaleOrderParams>({
    retry: false,
    mutationFn: async (params) => {
      const scoped = withCompanyScope(params, companyId)
      const orderId = await create(
        JSON.stringify(stdbParamsToJson(scoped, "CreateSaleOrderParams")),
        params.metadata,
        (metadata) => stdbBffCommandPost("create_sale_order", { params: stdbParamsToJson({ ...scoped, metadata }, "CreateSaleOrderParams") }),
      )
      return { orderId }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sale-orders", rqBigIntKey(organizationId)] }),
  })
}

/** The one `confirm_sales_order` invocation, shared by the mutation hook and the workflow action. */
export async function confirmSaleOrderCommand(
  companyId: bigint | undefined,
  orderId: bigint | number | string,
): Promise<void> {
  if (companyId == null || companyId === 0n) {
    throw new WorkflowError("validation", "companyId is required to confirm a sale order")
  }
  const { urlPath, init } = stdbBffCommandPost("confirm_sales_order", { companyId: companyId, orderId: orderId })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to confirm sale order")
  }
}

export function useConfirmSaleOrder(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (orderId: bigint | number | string) => confirmSaleOrderCommand(companyId, orderId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CONFIRM_SALE_ORDER_AFFECTS),
  })
}

/** Multi-WH promise ATP: refresh line scheduled_date / free_qty_today / SO commitment_date. */
export function useRefreshSaleOrderPromiseDates(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("refresh_sale_order_promise_dates", { companyId: companyId, orderId: orderId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw await salesReducerError(r, "Failed to refresh promise dates")
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      qc.invalidateQueries({ queryKey: ["sale-orders", k] })
      qc.invalidateQueries({ queryKey: ["sale-orders-to-approve", k] })
      qc.invalidateQueries({ queryKey: ["sale-order-lines", k] })
    },
  })
}

/** The one `send_sale_order_quotation` invocation, shared by the mutation hook and the workflow action. */
export async function sendSaleOrderQuotationCommand(orderId: bigint | number | string): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("send_sale_order_quotation", { orderId: orderId })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to send quotation")
  }
}

export function useSendSaleOrderQuotation(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: sendSaleOrderQuotationCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SEND_SALE_ORDER_QUOTATION_AFFECTS),
  })
}

/** The one `accept_sale_order_quotation` invocation, shared by the mutation hook and the workflow action. */
export async function acceptSaleOrderQuotationCommand(params: AcceptSaleOrderQuotationCommandInput): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("accept_sale_order_quotation", {
    orderId: toScalarU64(params.orderId),
    params: stdbParamsToJson(
      {
        signedBy: params.signedBy,
        signature: params.signature ?? null,
      },
      "AcceptSaleOrderQuotationParams",
    ),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to accept quotation")
  }
}

export function useAcceptSaleOrderQuotation(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: acceptSaleOrderQuotationCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, ACCEPT_SALE_ORDER_QUOTATION_AFFECTS),
  })
}

export function useApplySalePromotion(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: { orderId: bigint | number | string; promotionCode: string }) => {
      const { urlPath, init } = stdbBffCommandPost("apply_sale_promotion_to_order", { orderId: toScalarU64(params.orderId), params: stdbParamsToJson({ promotionCode: params.promotionCode }) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await r.text().catch(() => "Failed to apply promotion"))
    },
    onSuccess: async () => {
      const orgKey = rqBigIntKey(organizationId)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sale-orders", orgKey] }),
        qc.invalidateQueries({ queryKey: ["sale-order-lines", orgKey] }),
      ])
    },
  })
}

export function useApplySaleOrderOptions(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("apply_sale_order_options", { orderId: toScalarU64(orderId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await r.text().catch(() => "Failed to apply options"))
    },
    onSuccess: async () => {
      const orgKey = rqBigIntKey(organizationId)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sale-orders", orgKey] }),
        qc.invalidateQueries({ queryKey: ["sale-order-lines", orgKey] }),
      ])
    },
  })
}

/** The one `cancel_sale_order` invocation, shared by the mutation hook and the workflow action. */
export async function cancelSaleOrderCommand(params: {
  orderId: bigint | number | string
  reason?: string | null
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("cancel_sale_order", { orderId: params.orderId, reason: params.reason ?? null })
  const r = await apiFetch(urlPath, init)
  if (r.ok) return
  const error = workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to cancel sale order")
  if (/invoic/i.test(error.message)) {
    throw new WorkflowError(
      error.kind,
      `${error.message} — create an RMA and credit note instead of cancelling an invoiced order.`,
      { status: error.status },
    )
  }
  throw error
}

export function useCancelSaleOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: cancelSaleOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CANCEL_SALE_ORDER_AFFECTS),
  })
}

/** The one `compute_so_totals` invocation, shared by the mutation hook and the workflow action. */
export async function computeSaleOrderTotalsCommand(orderId: bigint | number | string): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("compute_so_totals", { orderId: orderId })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to recalculate order totals")
  }
}

export function useComputeSoTotals(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: computeSaleOrderTotalsCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, COMPUTE_SALE_ORDER_TOTALS_AFFECTS),
  })
}

/** The one `update_sale_order` invocation, shared by the mutation hook and the workflow action. */
export async function updateSaleOrderCommand(
  companyId: bigint,
  { orderId, params }: UpdateSaleOrderCommandInput,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("update_sale_order", { companyId: companyId, orderId: toScalarU64(orderId), params: stdbParamsToJson(finalizeUpdateSaleOrderParams(params), "UpdateSaleOrderParams") })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to update sale order")
  }
}

export function useUpdateSaleOrder(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, UpdateSaleOrderCommandInput>({
    mutationFn: (input) => updateSaleOrderCommand(companyId, input),
    onSuccess: () => invalidateQueryResources(qc, organizationId, UPDATE_SALE_ORDER_AFFECTS),
  })
}

async function saleOrderLockCommand(
  operation: "lock_sale_order" | "unlock_sale_order",
  orderId: bigint | number | string,
  fallback: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(operation, { orderId: toScalarU64(orderId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const lockSaleOrderCommand = (orderId: bigint | number | string) =>
  saleOrderLockCommand("lock_sale_order", orderId, "Failed to lock sale order")

export const unlockSaleOrderCommand = (orderId: bigint | number | string) =>
  saleOrderLockCommand("unlock_sale_order", orderId, "Failed to unlock sale order")

export function useLockSaleOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint | number | string>({
    mutationFn: lockSaleOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SALE_ORDER_LOCK_AFFECTS),
  })
}

export function useUnlockSaleOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint | number | string>({
    mutationFn: unlockSaleOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SALE_ORDER_LOCK_AFFECTS),
  })
}

/** The one `create_sale_order_line` invocation, shared by the mutation hook and the workflow action. */
export async function createSaleOrderLineCommand({ orderId, params }: CreateSaleOrderLineCommandInput): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("create_sale_order_line", { orderId: toScalarU64(orderId), params: stdbParamsToJson(params as object, "CreateSaleOrderLineParams") })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create sale order line")
  }
}

/** The one `update_sale_order_line` invocation, shared by the mutation hook and the workflow action. */
export async function updateSaleOrderLineCommand(
  companyId: bigint,
  { lineId, params }: UpdateSaleOrderLineCommandInput,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("update_sale_order_line", { companyId: companyId, lineId: toScalarU64(lineId), params: stdbParamsToJson(params as object) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to update sale order line")
  }
}

/** The one `delete_sale_order_line` invocation, shared by the mutation hook and the workflow action. */
export async function deleteSaleOrderLineCommand(lineId: bigint | number | string): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("delete_sale_order_line", { lineId: toScalarU64(lineId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to delete sale order line")
  }
}

export function useCreateSaleOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateSaleOrderLineCommandInput>({
    mutationFn: createSaleOrderLineCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SALE_ORDER_LINE_AFFECTS),
  })
}

export function useUpdateSaleOrderLine(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, UpdateSaleOrderLineCommandInput>({
    mutationFn: (input) => updateSaleOrderLineCommand(companyId, input),
    onSuccess: () => invalidateQueryResources(qc, organizationId, SALE_ORDER_LINE_AFFECTS),
  })
}

export function useDeleteSaleOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint | number | string>({
    mutationFn: deleteSaleOrderLineCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SALE_ORDER_LINE_AFFECTS),
  })
}

/** The one `create_invoice_from_sale_order` invocation, shared by the mutation hook and the workflow action. */
export async function createInvoiceFromSaleOrderCommand({
  orderId,
  params,
}: CreateInvoiceFromSaleOrderInput): Promise<void> {
  const u64 = (v: bigint | number | string) => (typeof v === "bigint" ? v : BigInt(String(v)))
  const encodedParams = stdbParamsToJson(
    {
      journalId: params.journalId,
      defaultIncomeAccountId: params.defaultIncomeAccountId,
      receivableLine: stdbParamsToJson(
        params.receivableLine as object,
        "AddAccountMoveLineParams",
      ),
      incomeLine: stdbParamsToJson(params.incomeLine as object, "AddAccountMoveLineParams"),
      metadata: params.metadata,
    } as object,
    "CreateInvoiceFromSaleOrderParams",
  )
  const { urlPath, init } = stdbBffCommandPost("create_invoice_from_sale_order", { saleOrderId: u64(orderId), params: encodedParams })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create invoice")
  }
}

export function useCreateInvoiceFromSaleOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateInvoiceFromSaleOrderInput>({
    mutationFn: createInvoiceFromSaleOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CREATE_INVOICE_FROM_SALE_ORDER_AFFECTS),
  })
}
