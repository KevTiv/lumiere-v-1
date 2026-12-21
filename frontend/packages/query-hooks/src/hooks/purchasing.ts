"use client"


import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { useErpSession } from "@lumiere/erp-session"
/**
 * Purchasing hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the Purchasing module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 *
 * Added lifecycle hooks for purchase orders and requisitions so the UI can
 * confirm, send, cancel, submit, approve, and close records without falling
 * back to ad-hoc reducer calls.
 */


import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { apiFetch, fetchQueryList, coalesceQueryInitialData, rqBigIntKey, type QueryRow } from "../http"
import { invalidateResourceQueries, useSubscriptionAwareQuery } from "../subscription-query"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import {
  encodeIdentity,
  encodeOptionalString,
  encodeOptionalU64,
  stdbParamsToJson,
} from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { invalidateStdbQueryResources } from "./stdb"
import { invalidateQueryResources } from "./workflow"
import {
  executePurchaseOrderCreation,
  keyedOperationU64,
  toCreatePurchaseOrderOnceParams,
  purchaseOrderStorageKey,
  type PurchaseOrderCreationResult,
} from "./purchasing-order-invocation"
import { toSubmitSupplierIntakeParams } from "./purchasing-supplier-intake"
import {
  APPLY_LANDED_COST_AFFECTS,
  AWARD_RFQ_BID_AFFECTS,
  CANCEL_PURCHASE_ORDER_AFFECTS,
  CONFIRM_PURCHASE_RETURN_AFFECTS,
  LANDED_COST_DRAFT_AFFECTS,
  POST_LANDED_COST_AFFECTS,
  RELEASE_BLANKET_AFFECTS,
  SUPPLIER_INTAKE_TRANSITION_AFFECTS,
  VENDOR_CREDIT_FROM_RETURN_AFFECTS,
  CONFIRM_PURCHASE_ORDER_AFFECTS,
  CONVERT_REQUISITION_AFFECTS,
  CREATE_BILL_FROM_PURCHASE_ORDER_AFFECTS,
  RECEIVE_PO_LINE_AFFECTS,
  REQUISITION_TRANSITION_AFFECTS,
  SEND_PURCHASE_ORDER_AFFECTS,
  WorkflowError,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import type {
  CreatePurchaseOrderParams,
  CreatePartnerBankParams,
  CreatePurchaseRequisitionParams,
  PurchaseBlanketOrder,
  PurchaseBlanketOrderLine,
  PurchaseBlanketRelease,
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseRequisition,
  PurchaseRfq,
  PurchaseRfqBid,
  StockLandedCost,
  StockLandedCostLines,
  ResPartnerBank,
  SupplierIntakeRequest,
  AddPurchaseOrderLineParams,
  UpdatePurchaseOrderParams,
  UpdatePurchaseOrderLineParams,
  CreateLandedCostParams,
  UpdateLandedCostParams,
  AddLandedCostLineParams,
} from "@lumiere/stdb/types"

import { mergeReducerParams } from "./params-merge-utils"

const CREATE_PURCHASE_REQUISITION_DEFAULTS: Record<string, unknown> = {
  multipleProduct: false,
  lineIds: [],
  lines: [],
  purchaseIds: [],
  activityIds: [],
  messageFollowerIds: [],
  messageIds: [],
}

const ADD_PURCHASE_ORDER_LINE_DEFAULTS: Record<string, unknown> = {
  discount: 0,
  taxIds: [],
}

function invalidateLandedAndPo(qc: QueryClient, organizationId: bigint) {
  const k = rqBigIntKey(organizationId)
  void qc.invalidateQueries({ queryKey: ['landed-costs', k] })
  void qc.invalidateQueries({ queryKey: ['landed-cost-lines', k] })
  void qc.invalidateQueries({ queryKey: ['purchase-orders', k] })
}

function invalidateSupplierIntakes(qc: QueryClient, organizationId: bigint) {
  const k = rqBigIntKey(organizationId)
  void qc.invalidateQueries({ queryKey: ['supplier-intakes', k] })
  void qc.invalidateQueries({ queryKey: ['contacts', k] })
}

import { responseErrorMessage as parseCallErrorPo } from "@lumiere/api-client/response-error"

// ── Reads ────────────────────────────────────────────────────────────────────

export const purchaseOrdersQueryOptions = (organizationId: bigint) => ({
  queryKey: ['purchase-orders', rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList('/api/query/purchase-orders', 'Failed to fetch purchase orders'),
  staleTime: 30_000,
})

export function usePurchaseOrders(
  organizationId: bigint,
  initialData?: PurchaseOrder[],
) {
  return useQuery<PurchaseOrder[]>({
    ...purchaseOrdersQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `purchase_order.state = ToApprove`. */
export function usePurchaseOrdersToApprove(organizationId: bigint, initialData?: PurchaseOrder[]) {
  return useQuery<PurchaseOrder[]>({
    queryKey: ['purchase-orders-to-approve', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/purchase-orders-to-approve',
        'Failed to fetch purchase orders awaiting approval',
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `purchase_order.receipt_status = partial`. */
export function usePurchaseOrdersPartialReceipt(organizationId: bigint, initialData?: PurchaseOrder[]) {
  return useQuery<PurchaseOrder[]>({
    queryKey: ['purchase-orders-partial-receipt', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/purchase-orders-partial-receipt',
        'Failed to fetch partially received purchase orders',
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `purchase_order_line.match_state = over_billed`. */
export function usePurchaseOrderLinesOverBilled(organizationId: bigint, initialData?: PurchaseOrderLine[]) {
  return useQuery<PurchaseOrderLine[]>({
    queryKey: ['purchase-order-lines-over-billed', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/purchase-order-lines-over-billed',
        'Failed to fetch over-billed purchase order lines',
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePurchaseOrderLines(
  organizationId: bigint,
  initialData?: PurchaseOrderLine[],
) {
  return useQuery<PurchaseOrderLine[]>({
    queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/purchase-order-lines', 'Failed to fetch purchase order lines'),
    staleTime: 5_000,
    refetchOnMount: "always",
    initialData: coalesceQueryInitialData(initialData),
  })
}

export const purchaseRequisitionsQueryOptions = (organizationId: bigint) => ({
  queryKey: ['purchase-requisitions', rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList('/api/query/purchase-requisitions', 'Failed to fetch purchase requisitions'),
  staleTime: 30_000,
})

export function usePurchaseRequisitions(
  organizationId: bigint,
  initialData?: PurchaseRequisition[],
) {
  return useQuery<PurchaseRequisition[]>({
    ...purchaseRequisitionsQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export const purchaseReturnsQueryOptions = (organizationId: bigint) => ({
  queryKey: ['purchase-returns', rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList('/api/query/purchase-returns', 'Failed to fetch purchase returns'),
  staleTime: 30_000,
})

export function usePurchaseReturns(
  organizationId: bigint,
  initialData?: QueryRow[],
) {
  return useQuery<QueryRow[]>({
    ...purchaseReturnsQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export const purchaseReturnLinesQueryOptions = (organizationId: bigint) => ({
  queryKey: ['purchase-return-lines', rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList('/api/query/purchase-return-lines', 'Failed to fetch purchase return lines'),
  staleTime: 30_000,
})

export function usePurchaseReturnLines(
  organizationId: bigint,
  initialData?: QueryRow[],
) {
  return useQuery<QueryRow[]>({
    ...purchaseReturnLinesQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export const purchaseRfqsQueryOptions = (organizationId: bigint) => ({
  queryKey: ['purchase-rfqs', rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList('/api/query/purchase-rfqs', 'Failed to fetch purchase RFQs'),
  staleTime: 30_000,
})

export function usePurchaseRfqs(organizationId: bigint, initialData?: PurchaseRfq[]) {
  return useQuery<PurchaseRfq[]>({
    ...purchaseRfqsQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePurchaseRfqBids(organizationId: bigint, initialData?: PurchaseRfqBid[]) {
  return useQuery<PurchaseRfqBid[]>({
    queryKey: ['purchase-rfq-bids', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/purchase-rfq-bids', 'Failed to fetch RFQ bids'),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useLandedCosts(organizationId: bigint, initialData?: StockLandedCost[]) {
  return useQuery<StockLandedCost[]>({
    queryKey: ['landed-costs', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/landed-costs', 'Failed to fetch landed costs'),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useLandedCostLines(organizationId: bigint, initialData?: StockLandedCostLines[]) {
  return useQuery<StockLandedCostLines[]>({
    queryKey: ['landed-cost-lines', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/landed-cost-lines', 'Failed to fetch landed cost lines'),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useSupplierIntakes(organizationId: bigint, initialData?: SupplierIntakeRequest[]) {
  return useQuery<SupplierIntakeRequest[]>({
    queryKey: ['supplier-intakes', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/supplier-intakes', 'Failed to fetch supplier intakes'),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePartnerBanks(organizationId: bigint, initialData?: ResPartnerBank[]) {
  return useQuery<ResPartnerBank[]>({
    queryKey: ['partner-banks', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/partner-banks', 'Failed to fetch partner bank accounts'),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Subscription-aware blanket order list with an HTTP fallback. */
export function usePurchaseBlanketOrders(organizationId: bigint, initialData?: PurchaseBlanketOrder[]) {
  return useSubscriptionAwareQuery("purchase-blanket-orders", organizationId, { initialData })
}

/** Subscription-aware blanket order line list with an HTTP fallback. */
export function usePurchaseBlanketOrderLines(organizationId: bigint, initialData?: PurchaseBlanketOrderLine[]) {
  return useSubscriptionAwareQuery("purchase-blanket-order-lines", organizationId, { initialData })
}

/** Subscription-aware blanket release list with an HTTP fallback. */
export function usePurchaseBlanketReleases(organizationId: bigint, initialData?: PurchaseBlanketRelease[]) {
  return useSubscriptionAwareQuery("purchase-blanket-releases", organizationId, { initialData })
}


// ── Mutations ────────────────────────────────────────────────────────────────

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
      qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
  })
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
      if (!r.ok) throw new Error('Failed to create purchase requisition')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['purchase-requisitions', k] })
      void qc.invalidateQueries({ queryKey: ['purchase-requisition-lines', k] })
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
      void qc.invalidateQueries({ queryKey: ['purchase-requisitions', k] })
      void qc.invalidateQueries({ queryKey: ['purchase-requisition-lines', k] })
    },
  })
}

// ── Commands ─────────────────────────────────────────────────────────────────
// One invocation per reducer, shared by the mutation hooks below and the procure-to-pay workflow
// actions (`purchasing-workflow.ts`); failures are typed so surfaces can present them uniformly.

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
  pending: import("./purchasing-receipt-invocation").PendingReceipt,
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

type LandedCostReducer = "compute_landed_costs" | "post_landed_costs" | "cancel_landed_cost"

async function landedCostCommand(reducer: LandedCostReducer, landedCostId: ScalarId, fallback: string): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, { landedCostId: toScalarU64(landedCostId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const computeLandedCostsCommand = (landedCostId: ScalarId) =>
  landedCostCommand("compute_landed_costs", landedCostId, "Failed to compute landed costs")
export const postLandedCostsCommand = (landedCostId: ScalarId) =>
  landedCostCommand("post_landed_costs", landedCostId, "Failed to post landed costs")
export const cancelLandedCostCommand = (landedCostId: ScalarId) =>
  landedCostCommand("cancel_landed_cost", landedCostId, "Failed to cancel landed cost")

export async function applyLandedCostsCommand(
  companyId: bigint | undefined,
  landedCostId: ScalarId,
): Promise<void> {
  if (companyId == null || companyId === 0n) {
    throw new WorkflowError("validation", "companyId is required to apply landed costs")
  }
  const { urlPath, init } = stdbBffCommandPost("apply_landed_costs", {
    companyId: companyId,
    landedCostId: toScalarU64(landedCostId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to apply landed costs")
  }
}

export async function reviewSupplierIntakeCommand({
  intakeId,
  notes,
}: {
  intakeId: ScalarId
  notes?: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("review_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    notes: notes ?? null,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to review supplier intake")
  }
}

export async function approveSupplierIntakeCommand({
  intakeId,
  partnerId,
}: {
  intakeId: ScalarId
  partnerId: ScalarId
}): Promise<void> {
  if (partnerId === "" || Number(partnerId) <= 0) {
    throw new WorkflowError("validation", "Link a vendor partner to the supplier intake before approving it")
  }
  const { urlPath, init } = stdbBffCommandPost("approve_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    partnerId: toScalarU64(partnerId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to approve supplier intake")
  }
}

export async function rejectSupplierIntakeCommand({
  intakeId,
  reason,
}: {
  intakeId: ScalarId
  reason: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("reject_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    rejectionReason: reason,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to reject supplier intake")
  }
}

export async function holdSupplierIntakeCommand({
  intakeId,
  reason,
}: {
  intakeId: ScalarId
  reason: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("hold_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    notes: reason,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to hold supplier intake")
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

export type VendorCreditFromReturnParams = {
  journalId: ScalarId
  expenseAccountId: ScalarId
  payableAccountId: ScalarId
  metadata?: string | null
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

export async function releaseBlanketToPoCommand(
  companyId: bigint,
  { blanketOrderId, params }: { blanketOrderId: ScalarId; params: ReleaseBlanketToPoParams },
): Promise<void> {
  const encoded = stdbParamsToJson({
    idempotencyKey: params.idempotencyKey,
    lines: params.lines,
    notes: encodeOptionalString(params.notes),
    datePlanned: optTs(params.datePlanned),
    metadata: encodeOptionalString(params.metadata),
  })
  const { urlPath, init } = stdbBffCommandPost("release_blanket_to_po", {
    companyId: companyId,
    blanketOrderId: toScalarU64(blanketOrderId),
    params: encoded,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to release blanket order")
  }
}

// Re-export cross-domain dependency so callers import from one place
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
      const { urlPath, init } = stdbBffCommandPost("add_purchase_order_line", { orderId: toScalarU64(orderId), params: stdbParamsToJson(
            mergeReducerParams(ADD_PURCHASE_ORDER_LINE_DEFAULTS, params as Record<string, unknown>) as object,
            "AddPurchaseOrderLineParams",
          ) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to add purchase order line')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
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
      if (!r.ok) throw new Error('Failed to remove purchase order line')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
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
      if (!r.ok) throw new Error('Failed to invoice purchase order line')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
      ])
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

export function useComputePurchaseOrderTotals(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (orderId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("compute_purchase_order_totals", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to compute purchase order totals')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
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
      if (!r.ok) throw new Error('Failed to compute purchase order line totals')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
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
      const scoped = withCompanyScope(params as Record<string, unknown>, companyId)
      const cid =
        companyId != null
          ? Number(companyId)
          : scoped.companyId != null
            ? Number(scoped.companyId)
            : undefined
      if (cid == null || !Number.isFinite(cid)) {
        throw new Error('companyId is required to update purchase order')
      }
      const { companyId: _drop, ...payload } = scoped
      const { urlPath, init } = stdbBffCommandPost("update_purchase_order", { companyId: BigInt(cid), orderId: toScalarU64(orderId), params: stdbParamsToJson(payload as object, "UpdatePurchaseOrderParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update purchase order')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
  })
}

export function useLockPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (orderId) => {
      const { urlPath, init } = stdbBffCommandPost("lock_purchase_order", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to lock purchase order')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
  })
}

export function useUnlockPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (orderId) => {
      const { urlPath, init } = stdbBffCommandPost("unlock_purchase_order", { orderId: toScalarU64(orderId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to unlock purchase order')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdatePurchaseOrderLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { lineId: ScalarId; params: Partial<UpdatePurchaseOrderLineParams> }>({
    mutationFn: async ({ lineId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_purchase_order_line", { lineId: toScalarU64(lineId), params: stdbParamsToJson(params as object, "UpdatePurchaseOrderLineParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update purchase order line')
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] }),
        qc.invalidateQueries({ queryKey: ['purchase-order-lines', rqBigIntKey(organizationId)] }),
      ])
    },
  })
}

// ── Landed Costs ──────────────────────────────────────────────────────────────

export function useCreateLandedCost(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLandedCostParams & { companyId?: ScalarId }>({
    mutationFn: async (params) => {
      const scoped = withCompanyScope(params as Record<string, unknown>, companyId)
      const cid =
        companyId != null
          ? Number(companyId)
          : scoped.companyId != null
            ? Number(scoped.companyId)
            : undefined
      if (cid == null || !Number.isFinite(cid)) {
        throw new Error('companyId is required to create landed cost')
      }
      const { companyId: _drop, ...payload } = scoped
      const { urlPath, init } = stdbBffCommandPost("create_landed_cost", { companyId: BigInt(cid), params: stdbParamsToJson(payload as object, "CreateLandedCostParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create landed cost')
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useUpdateLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; params: Partial<UpdateLandedCostParams> }>({
    mutationFn: async ({ landedCostId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_landed_cost", { landedCostId: toScalarU64(landedCostId), params: stdbParamsToJson(params as object, "UpdateLandedCostParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update landed cost')
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useDeleteLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (landedCostId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_landed_cost", { landedCostId: toScalarU64(landedCostId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to delete landed cost')
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useAddLandedCostLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; params: AddLandedCostLineParams }>({
    mutationFn: async ({ landedCostId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("add_landed_cost_line", { landedCostId: toScalarU64(landedCostId), params: stdbParamsToJson(params as object, "AddLandedCostLineParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to add landed cost line')
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useRemoveLandedCostLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; lineId: ScalarId }>({
    mutationFn: async ({ lineId }) => {
      const { urlPath, init } = stdbBffCommandPost("remove_landed_cost_line", { lineId: toScalarU64(lineId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to remove landed cost line')
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useComputeLandedCosts(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: computeLandedCostsCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, LANDED_COST_DRAFT_AFFECTS),
  })
}

export function usePostLandedCosts(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: postLandedCostsCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, POST_LANDED_COST_AFFECTS),
  })
}

export function useApplyLandedCosts(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; companyId?: ScalarId }>({
    mutationFn: ({ landedCostId, companyId: rowCompany }) =>
      applyLandedCostsCommand(companyId ?? (rowCompany != null ? BigInt(String(rowCompany)) : undefined), landedCostId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, APPLY_LANDED_COST_AFFECTS),
  })
}

export function useCancelLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: cancelLandedCostCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, LANDED_COST_DRAFT_AFFECTS),
  })
}

export function useCreateSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("submit_supplier_intake", {
        params: toSubmitSupplierIntakeParams(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to submit supplier intake')
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useUpdateSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; params: Record<string, unknown> }>({
    mutationFn: async ({ intakeId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_supplier_intake", { intakeId: toScalarU64(intakeId), params: stdbParamsToJson(params as object) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update supplier intake')
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useDeleteSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (intakeId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_supplier_intake", { intakeId: toScalarU64(intakeId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to delete supplier intake')
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

/** Submits a new supplier intake (same reducer as {@link useCreateSupplierIntake}). */
export function useSubmitSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("submit_supplier_intake", {
        params: toSubmitSupplierIntakeParams(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to submit supplier intake')
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useReviewSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reviewerNotes?: string }>({
    mutationFn: ({ intakeId, reviewerNotes }) => reviewSupplierIntakeCommand({ intakeId, notes: reviewerNotes }),
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useApproveSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; partnerId: ScalarId }>({
    mutationFn: approveSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useRejectSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reason: string }>({
    mutationFn: rejectSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useHoldSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reason: string }>({
    mutationFn: holdSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export type CreateBillFromPurchaseOrderInput = {
  orderId: ScalarId
  params: import("@lumiere/stdb/types").CreateBillFromPurchaseOrderParams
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

export function useCreateBillFromPurchaseOrder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateBillFromPurchaseOrderInput>({
    mutationFn: createBillFromPurchaseOrderCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, CREATE_BILL_FROM_PURCHASE_ORDER_AFFECTS),
  })
}

// ── CSV imports ───────────────────────────────────────────────────────────────

export function useImportPurchaseOrderCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_purchase_order_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ['purchase-orders', k] })
    },
  })
}

export function useImportPurchaseOrderLineCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_purchase_order_line_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ['purchase-order-lines', k] })
    },
  })
}

export function useImportSupplierInfoCsv(organizationId: bigint, productsQueryKeyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_supplier_info_csv", { csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['products', productsQueryKeyId] })
    },
  })
}

export function usePurchasingCsvImportMutations(organizationId: bigint, companyId: bigint) {
  return {
    importPurchaseOrder: useImportPurchaseOrderCsv(organizationId, companyId),
    importPurchaseOrderLine: useImportPurchaseOrderLineCsv(organizationId, companyId),
    importSupplierInfo: useImportSupplierInfoCsv(organizationId, companyId),
  }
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
      void qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] })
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
      void qc.invalidateQueries({ queryKey: ['purchase-orders', rqBigIntKey(organizationId)] })
    },
  })
}

export function useCreatePartnerBank(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const scopedCompanyId = options?.companyId
  return useMutation<void, Error, CreatePartnerBankParams>({
    mutationFn: async (params) => {
      const merged = mergeReducerParams(
        scopedCompanyId != null ? { companyId: scopedCompanyId } : {},
        params,
      )
      const { urlPath, init } = stdbBffCommandPost("create_partner_bank", { params: stdbParamsToJson(merged as object, "CreatePartnerBankParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['partner-banks', rqBigIntKey(organizationId)] })
    },
  })
}

export function useUpdatePartnerBank(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: { bankId: ScalarId; params: Record<string, unknown> }) => {
      const { urlPath, init } = stdbBffCommandPost("update_partner_bank", { bankId: toScalarU64(args.bankId), params: stdbParamsToJson(args.params as object) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['partner-banks', rqBigIntKey(organizationId)] })
    },
  })
}

export function useDeletePartnerBank(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (bankId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_partner_bank", { bankId: toScalarU64(bankId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['partner-banks', rqBigIntKey(organizationId)] })
    },
  })
}

// ── Wave C — RFQ / purchase returns (prompt-driven MVP) ───────────────────────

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

export type CreatePurchaseBlanketOrderParams = {
  name: string
  partnerId: bigint
  currencyId: bigint
  dateStart?: unknown | null
  dateEnd?: unknown | null
  lines: Array<{
    productId: bigint
    productUom: bigint
    committedQuantity: number
    priceUnit: number
    metadata?: string | null
  }>
  metadata?: string | null
}

export type ReleaseBlanketToPoParams = {
  idempotencyKey: string
  lines: Array<{ blanketLineId: bigint; quantity: number }>
  notes?: string | null
  datePlanned?: unknown | null
  metadata?: string | null
}

export type CreatePurchaseContractParams = {
  name: string
  partnerId: bigint
  dateStart?: unknown | null
  dateEnd?: unknown | null
  metadata?: string | null
}

export type UpsertVendorScorecardParams = {
  partnerId: bigint
  otifScore: number
  qualityScore: number
  metadata?: string | null
}

export type SetVendorRiskFlagParams = {
  partnerId: bigint
  isFlagged: boolean
  riskLevel: string
  reason?: string | null
  metadata?: string | null
}

export type CreateConsignmentAgreementParams = {
  name: string
  partnerId: bigint
  productId: bigint
  warehouseId: bigint
  metadata?: string | null
}

export type SetPurchaseApprovalDelegateParams = {
  principalIdentity: string
  delegateIdentity: string
  isActive: boolean
  metadata?: string | null
}

export type SetCommodityPriceIndexParams = {
  code: string
  rate: number
  asOf: Date | string
  metadata?: string | null
}

export type CreatePurchasingIntegrationIntentParams = {
  provider: string
  intentType: string
  purchaseOrderId?: bigint | null
  idempotencyKey: string
  requestPayload?: string | null
  metadata?: string | null
}

export type RecordPurchasingIntegrationResultParams = {
  status: string
  externalReference?: string | null
  lastError?: string | null
  metadata?: string | null
}

function optTs(v: unknown | null | undefined): { none: [] } | { some: unknown } {
  if (v == null || v === "") return { none: [] }
  return { some: v }
}

export function useCreatePurchaseBlanketOrder(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePurchaseBlanketOrderParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        name: params.name,
        partnerId: params.partnerId,
        currencyId: params.currencyId,
        dateStart: optTs(params.dateStart),
        dateEnd: optTs(params.dateEnd),
        lines: params.lines.map((line) => ({
          productId: line.productId,
          productUom: line.productUom,
          committedQuantity: line.committedQuantity,
          priceUnit: line.priceUnit,
          metadata: encodeOptionalString(line.metadata),
        })),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("create_purchase_blanket_order", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, [
        "purchase-blanket-orders",
        "purchase-blanket-order-lines",
      ]),
  })
}

export function useReleaseBlanketToPo(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { blanketOrderId: ScalarId; params: ReleaseBlanketToPoParams }>({
    mutationFn: (input) => releaseBlanketToPoCommand(companyId, input),
    // Blanket reads are subscription-aware: skip refetching while the live subscription updates them.
    onSuccess: () => invalidateResourceQueries(qc, organizationId, RELEASE_BLANKET_AFFECTS),
  })
}

export function useCreatePurchaseContract(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreatePurchaseContractParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        name: params.name,
        partnerId: params.partnerId,
        dateStart: optTs(params.dateStart),
        dateEnd: optTs(params.dateEnd),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("create_purchase_contract", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useUpsertVendorScorecard(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, UpsertVendorScorecardParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        partnerId: params.partnerId,
        otifScore: params.otifScore,
        qualityScore: params.qualityScore,
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("upsert_vendor_scorecard", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useSetVendorRiskFlag(organizationId: bigint, companyId: bigint) {
  return useMutation<void, Error, SetVendorRiskFlagParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        partnerId: params.partnerId,
        isFlagged: params.isFlagged,
        riskLevel: params.riskLevel,
        reason: encodeOptionalString(params.reason),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("set_vendor_risk_flag", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useCreateConsignmentAgreement(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreateConsignmentAgreementParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        name: params.name,
        partnerId: params.partnerId,
        productId: params.productId,
        warehouseId: params.warehouseId,
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("create_consignment_agreement", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useSetPurchaseApprovalDelegate(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, SetPurchaseApprovalDelegateParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        principalIdentity: encodeIdentity(params.principalIdentity),
        delegateIdentity: encodeIdentity(params.delegateIdentity),
        isActive: params.isActive,
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("set_purchase_approval_delegate", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => invalidateQueryResources(qc, organizationId, [
      "workflow-human-tasks-inbox", "workflow-human-tasks", "workflow-human-task-events", "purchase-approval-delegates",
    ]),
  })
}

export function useSetCommodityPriceIndex(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, SetCommodityPriceIndexParams>({
    mutationFn: async (params) => {
      const asOfDate =
        params.asOf instanceof Date ? params.asOf : new Date(String(params.asOf))
      const encoded = stdbParamsToJson({
        code: params.code,
        rate: params.rate,
        asOf: stbTimestampFromDate(asOfDate),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("set_commodity_price_index", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useCreatePurchasingIntegrationIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreatePurchasingIntegrationIntentParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson({
        provider: params.provider,
        intentType: params.intentType,
        purchaseOrderId: encodeOptionalU64(params.purchaseOrderId ?? null),
        idempotencyKey: params.idempotencyKey,
        requestPayload: encodeOptionalString(params.requestPayload),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("create_purchasing_integration_intent", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

export function useRecordPurchasingIntegrationResult(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<
    void,
    Error,
    {
      intentId: ScalarId
      params: RecordPurchasingIntegrationResultParams
    }
  >({
    mutationFn: async ({ intentId, params }) => {
      const encoded = stdbParamsToJson({
        status: params.status,
        externalReference: encodeOptionalString(params.externalReference),
        lastError: encodeOptionalString(params.lastError),
        metadata: encodeOptionalString(params.metadata),
      })
      const { urlPath, init } = stdbBffCommandPost("record_purchasing_integration_result", { companyId: companyId, intentId: toScalarU64(intentId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
  })
}

// Re-export cross-domain dependency so callers import from one place
export { useContacts } from "./crm"

// ── Types (re-exported so client components import from one place) ────────────
export type {
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseRequisition,
  StockLandedCost,
  StockLandedCostLines,
  ResPartnerBank,
  SupplierIntakeRequest,
}
