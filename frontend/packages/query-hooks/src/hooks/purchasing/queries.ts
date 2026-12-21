"use client"

import { useQuery } from "@tanstack/react-query"
import type {
  PurchaseBlanketOrder,
  PurchaseBlanketOrderLine,
  PurchaseBlanketRelease,
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseRequisition,
  PurchaseRfq,
  PurchaseRfqBid,
  ResPartnerBank,
  StockLandedCost,
  StockLandedCostLines,
  SupplierIntakeRequest,
} from "@lumiere/stdb/types"
import { coalesceQueryInitialData, fetchQueryList, rqBigIntKey, type QueryRow } from "../../http"
import { useSubscriptionAwareQuery } from "../../subscription-query"

export const purchaseOrdersQueryOptions = (organizationId: bigint) => ({
  queryKey: ["purchase-orders", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/purchase-orders", "Failed to fetch purchase orders"),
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
    queryKey: ["purchase-orders-to-approve", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/purchase-orders-to-approve",
        "Failed to fetch purchase orders awaiting approval",
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `purchase_order.receipt_status = partial`. */
export function usePurchaseOrdersPartialReceipt(organizationId: bigint, initialData?: PurchaseOrder[]) {
  return useQuery<PurchaseOrder[]>({
    queryKey: ["purchase-orders-partial-receipt", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/purchase-orders-partial-receipt",
        "Failed to fetch partially received purchase orders",
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `purchase_order_line.match_state = over_billed`. */
export function usePurchaseOrderLinesOverBilled(organizationId: bigint, initialData?: PurchaseOrderLine[]) {
  return useQuery<PurchaseOrderLine[]>({
    queryKey: ["purchase-order-lines-over-billed", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/purchase-order-lines-over-billed",
        "Failed to fetch over-billed purchase order lines",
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
    queryKey: ["purchase-order-lines", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/purchase-order-lines", "Failed to fetch purchase order lines"),
    staleTime: 5_000,
    refetchOnMount: "always",
    initialData: coalesceQueryInitialData(initialData),
  })
}

export const purchaseRequisitionsQueryOptions = (organizationId: bigint) => ({
  queryKey: ["purchase-requisitions", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/purchase-requisitions", "Failed to fetch purchase requisitions"),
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
  queryKey: ["purchase-returns", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/purchase-returns", "Failed to fetch purchase returns"),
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
  queryKey: ["purchase-return-lines", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/purchase-return-lines", "Failed to fetch purchase return lines"),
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
  queryKey: ["purchase-rfqs", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/purchase-rfqs", "Failed to fetch purchase RFQs"),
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
    queryKey: ["purchase-rfq-bids", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/purchase-rfq-bids", "Failed to fetch RFQ bids"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useLandedCosts(organizationId: bigint, initialData?: StockLandedCost[]) {
  return useQuery<StockLandedCost[]>({
    queryKey: ["landed-costs", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/landed-costs", "Failed to fetch landed costs"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useLandedCostLines(organizationId: bigint, initialData?: StockLandedCostLines[]) {
  return useQuery<StockLandedCostLines[]>({
    queryKey: ["landed-cost-lines", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/landed-cost-lines", "Failed to fetch landed cost lines"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useSupplierIntakes(organizationId: bigint, initialData?: SupplierIntakeRequest[]) {
  return useQuery<SupplierIntakeRequest[]>({
    queryKey: ["supplier-intakes", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/supplier-intakes", "Failed to fetch supplier intakes"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePartnerBanks(organizationId: bigint, initialData?: ResPartnerBank[]) {
  return useQuery<ResPartnerBank[]>({
    queryKey: ["partner-banks", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/partner-banks", "Failed to fetch partner bank accounts"),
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
