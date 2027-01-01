"use client"

import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import type { QueryResourceKey } from "@lumiere/stdb/generated/query-registry"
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

function usePurchasingCompanyScope(organizationId: bigint) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId =
    activeCompanyReady && activeCompanyId != null && activeCompanyId > 0
      ? activeCompanyId
      : null
  return {
    companyId,
    enabled: organizationId > 0n && Boolean(activeCompanyReady) && companyId != null,
  }
}

function purchasingListQueryOptions<Resource extends QueryResourceKey>(
  resource: Resource,
  organizationId: bigint,
  errorMessage: string,
  companyId?: bigint | number | null,
) {
  const validCompanyId = companyId != null && Number(companyId) > 0 ? companyId : null
  return {
    queryKey:
      validCompanyId != null
        ? ([resource, rqBigIntKey(organizationId), "company", String(validCompanyId)] as const)
        : ([resource, rqBigIntKey(organizationId)] as const),
    queryFn: () =>
      validCompanyId != null
        ? fetchQueryList<Resource>(
            `/api/query/${resource}?companyId=${encodeURIComponent(String(validCompanyId))}`,
            errorMessage,
          )
        : fetchQueryList<Resource>(`/api/query/${resource}`, errorMessage),
    staleTime: 30_000,
  }
}

export const purchaseOrdersQueryOptions = (
  organizationId: bigint,
  companyId?: bigint | number | null,
) =>
  purchasingListQueryOptions(
    "purchase-orders",
    organizationId,
    "Failed to fetch purchase orders",
    companyId,
  )

export function usePurchaseOrders(
  organizationId: bigint,
  _initialData?: PurchaseOrder[],
) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseOrder[]>({
    ...purchaseOrdersQueryOptions(organizationId, companyId),
    enabled,
  })
}

/** Server-bounded: `purchase_order.state = ToApprove`. */
export function usePurchaseOrdersToApprove(organizationId: bigint, _initialData?: PurchaseOrder[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseOrder[]>({
    ...purchasingListQueryOptions(
      "purchase-orders-to-approve",
      organizationId,
      "Failed to fetch purchase orders awaiting approval",
      companyId,
    ),
    enabled,
  })
}

/** Server-bounded: `purchase_order.receipt_status = partial`. */
export function usePurchaseOrdersPartialReceipt(organizationId: bigint, _initialData?: PurchaseOrder[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseOrder[]>({
    ...purchasingListQueryOptions(
      "purchase-orders-partial-receipt",
      organizationId,
      "Failed to fetch partially received purchase orders",
      companyId,
    ),
    enabled,
  })
}

/** Server-bounded: `purchase_order_line.match_state = over_billed`. */
export function usePurchaseOrderLinesOverBilled(organizationId: bigint, _initialData?: PurchaseOrderLine[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseOrderLine[]>({
    ...purchasingListQueryOptions(
      "purchase-order-lines-over-billed",
      organizationId,
      "Failed to fetch over-billed purchase order lines",
      companyId,
    ),
    enabled,
  })
}

export function usePurchaseOrderLines(
  organizationId: bigint,
  _initialData?: PurchaseOrderLine[],
) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseOrderLine[]>({
    ...purchasingListQueryOptions(
      "purchase-order-lines",
      organizationId,
      "Failed to fetch purchase order lines",
      companyId,
    ),
    enabled,
    staleTime: 5_000,
    refetchOnMount: "always",
  })
}

export const purchaseRequisitionsQueryOptions = (
  organizationId: bigint,
  companyId?: bigint | number | null,
) =>
  purchasingListQueryOptions(
    "purchase-requisitions",
    organizationId,
    "Failed to fetch purchase requisitions",
    companyId,
  )

export function usePurchaseRequisitions(
  organizationId: bigint,
  _initialData?: PurchaseRequisition[],
) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseRequisition[]>({
    ...purchaseRequisitionsQueryOptions(organizationId, companyId),
    enabled,
  })
}

export const purchaseReturnsQueryOptions = (
  organizationId: bigint,
  companyId?: bigint | number | null,
) =>
  purchasingListQueryOptions(
    "purchase-returns",
    organizationId,
    "Failed to fetch purchase returns",
    companyId,
  )

export function usePurchaseReturns(
  organizationId: bigint,
  _initialData?: QueryRow[],
) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<QueryRow[]>({
    ...purchaseReturnsQueryOptions(organizationId, companyId),
    enabled,
  })
}

export const purchaseReturnLinesQueryOptions = (
  organizationId: bigint,
  companyId?: bigint | number | null,
) =>
  purchasingListQueryOptions(
    "purchase-return-lines",
    organizationId,
    "Failed to fetch purchase return lines",
    companyId,
  )

export function usePurchaseReturnLines(
  organizationId: bigint,
  _initialData?: QueryRow[],
) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<QueryRow[]>({
    ...purchaseReturnLinesQueryOptions(organizationId, companyId),
    enabled,
  })
}

export const purchaseRfqsQueryOptions = (
  organizationId: bigint,
  companyId?: bigint | number | null,
) =>
  purchasingListQueryOptions(
    "purchase-rfqs",
    organizationId,
    "Failed to fetch purchase RFQs",
    companyId,
  )

export function usePurchaseRfqs(organizationId: bigint, _initialData?: PurchaseRfq[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseRfq[]>({
    ...purchaseRfqsQueryOptions(organizationId, companyId),
    enabled,
  })
}

export function usePurchaseRfqBids(organizationId: bigint, _initialData?: PurchaseRfqBid[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<PurchaseRfqBid[]>({
    ...purchasingListQueryOptions(
      "purchase-rfq-bids",
      organizationId,
      "Failed to fetch RFQ bids",
      companyId,
    ),
    enabled,
  })
}

export function useLandedCosts(organizationId: bigint, _initialData?: StockLandedCost[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<StockLandedCost[]>({
    ...purchasingListQueryOptions(
      "landed-costs",
      organizationId,
      "Failed to fetch landed costs",
      companyId,
    ),
    enabled,
  })
}

export function useLandedCostLines(organizationId: bigint, _initialData?: StockLandedCostLines[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<StockLandedCostLines[]>({
    ...purchasingListQueryOptions(
      "landed-cost-lines",
      organizationId,
      "Failed to fetch landed cost lines",
      companyId,
    ),
    enabled,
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

export function usePartnerBanks(organizationId: bigint, _initialData?: ResPartnerBank[]) {
  const { companyId, enabled } = usePurchasingCompanyScope(organizationId)
  return useQuery<ResPartnerBank[]>({
    ...purchasingListQueryOptions(
      "partner-banks",
      organizationId,
      "Failed to fetch partner bank accounts",
      companyId,
    ),
    enabled,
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
