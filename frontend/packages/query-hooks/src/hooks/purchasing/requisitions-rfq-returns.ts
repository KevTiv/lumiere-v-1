"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorPo } from "@lumiere/api-client/response-error"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import {
  AWARD_RFQ_BID_AFFECTS,
  CONFIRM_PURCHASE_RETURN_AFFECTS,
  CONVERT_REQUISITION_AFFECTS,
  REQUISITION_TRANSITION_AFFECTS,
  VENDOR_CREDIT_FROM_RETURN_AFFECTS,
  WorkflowError,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type { CreatePurchaseRequisitionParams } from "@lumiere/stdb/types"
import { apiFetch, rqBigIntKey } from "../../http"
import { mergeReducerParams } from "../params-merge-utils"
import { invalidateQueryResources } from "../workflow"
import {
  CREATE_PURCHASE_REQUISITION_DEFAULTS,
  type VendorCreditFromReturnParams,
} from "./shared"

async function requisitionCommand(
  reducer:
    | "submit_purchase_requisition"
    | "approve_purchase_requisition"
    | "close_purchase_requisition"
    | "cancel_purchase_requisition",
  requisitionId: bigint | number | string,
  fallback: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, { requisitionId: toScalarU64(requisitionId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const submitPurchaseRequisitionCommand = (requisitionId: bigint | number | string) =>
  requisitionCommand("submit_purchase_requisition", requisitionId, "Failed to submit purchase requisition")
export const approvePurchaseRequisitionCommand = (requisitionId: bigint | number | string) =>
  requisitionCommand("approve_purchase_requisition", requisitionId, "Failed to approve purchase requisition")
export const closePurchaseRequisitionCommand = (requisitionId: bigint | number | string) =>
  requisitionCommand("close_purchase_requisition", requisitionId, "Failed to close purchase requisition")
export const cancelPurchaseRequisitionCommand = (requisitionId: bigint | number | string) =>
  requisitionCommand("cancel_purchase_requisition", requisitionId, "Failed to cancel purchase requisition")

export async function convertPurchaseRequisitionToPoCommand(
  companyId: bigint | undefined,
  requisitionId: ScalarId,
): Promise<void> {
  if (companyId == null || companyId === 0n) {
    throw new WorkflowError("validation", "companyId is required to convert requisition to PO")
  }
  const { urlPath, init } = stdbBffCommandPost("convert_purchase_requisition_to_po", {
    companyId: companyId,
    requisitionId: toScalarU64(requisitionId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to convert requisition to PO")
  }
}

export async function awardPurchaseRfqBidCommand(
  companyId: bigint,
  { rfqId, bidId }: { rfqId: ScalarId; bidId: ScalarId },
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("award_purchase_rfq_bid", {
    companyId: companyId,
    rfqId: toScalarU64(rfqId),
    bidId: toScalarU64(bidId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to award RFQ bid")
  }
}

export async function confirmPurchaseReturnCommand(companyId: bigint, purchaseReturnId: ScalarId): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("confirm_purchase_return", {
    companyId: companyId,
    purchaseReturnId: toScalarU64(purchaseReturnId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to confirm purchase return")
  }
}

export async function createVendorCreditFromPurchaseReturnCommand(
  companyId: bigint,
  { purchaseReturnId, params }: { purchaseReturnId: ScalarId; params: VendorCreditFromReturnParams },
): Promise<void> {
  const encoded = stdbParamsToJson(
    {
      journalId: toScalarU64(params.journalId),
      expenseAccountId: toScalarU64(params.expenseAccountId),
      payableAccountId: toScalarU64(params.payableAccountId),
      metadata: params.metadata ?? null,
    },
    "CreateVendorCreditFromPurchaseReturnParams",
  )
  const { urlPath, init } = stdbBffCommandPost("create_vendor_credit_from_purchase_return", {
    companyId: companyId,
    purchaseReturnId: toScalarU64(purchaseReturnId),
    params: encoded,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create vendor credit")
  }
}

export function useCreatePurchaseRequisition(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const scopedCompanyId = options?.companyId
  return useMutation<void, Error, CreatePurchaseRequisitionParams>({
    mutationFn: async (params) => {
      const merged = mergeReducerParams(CREATE_PURCHASE_REQUISITION_DEFAULTS, params)
      const scoped = withCompanyScope(merged, scopedCompanyId)
      const { urlPath, init } = stdbBffCommandPost("create_purchase_requisition", { params: stdbParamsToJson(scoped as object, "CreatePurchaseRequisitionParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create purchase requisition")
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["purchase-requisitions", k] })
      void qc.invalidateQueries({ queryKey: ["purchase-requisition-lines", k] })
    },
  })
}

export function useAddPurchaseRequisitionLine(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      requisitionId: ScalarId
      productId: ScalarId
      productUom: ScalarId
      productUomQty: number
      name?: string | null
      sequence?: number | null
    }
  >({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        {
          productId: toScalarU64(params.productId),
          productUom: toScalarU64(params.productUom),
          productUomQty: params.productUomQty,
          name: params.name ?? null,
          sequence: params.sequence ?? null,
        },
        "AddPurchaseRequisitionLineParams",
      )
      const { urlPath, init } = stdbBffCommandPost("add_purchase_requisition_line", { companyId: companyId, requisitionId: toScalarU64(params.requisitionId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["purchase-requisitions", k] })
      void qc.invalidateQueries({ queryKey: ["purchase-requisition-lines", k] })
    },
  })
}

export function useSubmitPurchaseRequisition(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: submitPurchaseRequisitionCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, REQUISITION_TRANSITION_AFFECTS),
  })
}

export function useApprovePurchaseRequisition(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: approvePurchaseRequisitionCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, REQUISITION_TRANSITION_AFFECTS),
  })
}

export function useConvertPurchaseRequisitionToPo(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: (requisitionId) => convertPurchaseRequisitionToPoCommand(companyId, requisitionId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CONVERT_REQUISITION_AFFECTS),
  })
}

export function useClosePurchaseRequisition(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: closePurchaseRequisitionCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, REQUISITION_TRANSITION_AFFECTS),
  })
}

export function useCancelPurchaseRequisition(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: cancelPurchaseRequisitionCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, REQUISITION_TRANSITION_AFFECTS),
  })
}

export function useCreatePurchaseRfq(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      requisitionId?: ScalarId | null
      currencyId: ScalarId
      notes?: string | null
      lines: Array<{
        productId: ScalarId
        productUom: ScalarId
        productUomQty: number
        name?: string | null
        sequence?: number | null
      }>
      metadata?: string | null
    }
  >({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        {
          requisitionId:
            params.requisitionId != null
              ? toScalarU64(params.requisitionId)
              : null,
          currencyId: toScalarU64(params.currencyId),
          notes: params.notes ?? null,
          lines: params.lines.map((l) => ({
            productId: toScalarU64(l.productId),
            productUom: toScalarU64(l.productUom),
            productUomQty: l.productUomQty,
            name: l.name ?? null,
            sequence: l.sequence ?? null,
          })),
          metadata: params.metadata ?? null,
        },
        "CreatePurchaseRfqParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_purchase_rfq", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["purchase-rfqs", k] })
      void qc.invalidateQueries({ queryKey: ["purchase-rfq-lines", k] })
    },
  })
}

export function useAddPurchaseRfqBid(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      rfqId: ScalarId
      partnerId: ScalarId
      currencyId: ScalarId
      priceUnit: number
      notes?: string | null
    }
  >({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        {
          partnerId: toScalarU64(params.partnerId),
          currencyId: toScalarU64(params.currencyId),
          priceUnit: params.priceUnit,
          notes: params.notes ?? null,
        },
        "CreatePurchaseRfqBidParams",
      )
      const { urlPath, init } = stdbBffCommandPost("add_purchase_rfq_bid", { companyId: companyId, rfqId: toScalarU64(params.rfqId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["purchase-rfqs", k] })
      void qc.invalidateQueries({ queryKey: ["purchase-rfq-bids", k] })
    },
  })
}

export function useAwardPurchaseRfqBid(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, { rfqId: ScalarId; bidId: ScalarId }>({
    mutationFn: (input) => awardPurchaseRfqBidCommand(companyId, input),
    onSuccess: () => invalidateQueryResources(qc, organizationId, AWARD_RFQ_BID_AFFECTS),
  })
}

export function useCreatePurchaseReturn(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      purchaseOrderId?: ScalarId | null
      partnerId: ScalarId
      returnReason?: string | null
      lines: Array<{
        purchaseOrderLineId?: ScalarId | null
        productId: ScalarId
        productUom: ScalarId
        productUomQty: number
        priceUnit: number
        toRefund: boolean
      }>
    }
  >({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        {
          purchaseOrderId:
            params.purchaseOrderId != null
              ? toScalarU64(params.purchaseOrderId)
              : null,
          partnerId: toScalarU64(params.partnerId),
          returnReason: params.returnReason ?? null,
          lines: params.lines.map((l) => ({
            purchaseOrderLineId:
              l.purchaseOrderLineId != null
                ? toScalarU64(l.purchaseOrderLineId)
                : null,
            productId: toScalarU64(l.productId),
            productUom: toScalarU64(l.productUom),
            productUomQty: l.productUomQty,
            priceUnit: l.priceUnit,
            toRefund: l.toRefund,
          })),
        },
        "CreatePurchaseReturnParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_purchase_return", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["purchase-returns", k] })
      void qc.invalidateQueries({ queryKey: ["purchase-return-lines", k] })
    },
  })
}

export function useConfirmPurchaseReturn(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: (purchaseReturnId) => confirmPurchaseReturnCommand(companyId, purchaseReturnId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CONFIRM_PURCHASE_RETURN_AFFECTS),
  })
}

export function useCreateVendorCreditFromPurchaseReturn(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, VendorCreditFromReturnParams & { purchaseReturnId: ScalarId }>({
    mutationFn: ({ purchaseReturnId, ...params }) =>
      createVendorCreditFromPurchaseReturnCommand(companyId, { purchaseReturnId, params }),
    onSuccess: () => invalidateQueryResources(qc, organizationId, VENDOR_CREDIT_FROM_RETURN_AFFECTS),
  })
}
