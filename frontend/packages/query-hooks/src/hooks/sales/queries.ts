"use client"

import { useQuery } from "@tanstack/react-query"
import type {
  DeliveryCarrier,
  DeliveryPriceRule,
  PosLoyaltyCard,
  PosLoyaltyProgram,
  PosPaymentMethod,
  ProductPricelist,
  ProductPricelistItem,
  ReturnOrder,
  ReturnOrderLine,
  SaleCommission,
  SaleOrder,
  SaleOrderLine,
  ShippingMethod,
  StockPickingBatch,
} from "@lumiere/stdb/types"
import { coalesceQueryInitialData, fetchQueryList, rqBigIntKey, type QueryRows } from "../../http"
import { companyScopedListQueryOptions, useActiveCompanyScope } from "../../company-query"

export const saleOrdersQueryOptions = (organizationId: bigint) => ({
  queryKey: ["sale-orders", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/sale-orders", "Failed to fetch sale orders"),
  staleTime: 30_000,
})

export const returnOrdersQueryOptions = (organizationId: bigint) => ({
  queryKey: ["return-orders", rqBigIntKey(organizationId)] as const,
  queryFn: () => fetchQueryList("/api/query/return-orders", "Failed to fetch return orders"),
  staleTime: 30_000,
})

export function useSaleOrders(
  organizationId: bigint,
  initialData?: SaleOrder[],
) {
  return useQuery<SaleOrder[]>({
    ...saleOrdersQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useSaleOrderLines(
  organizationId: bigint,
  initialData?: SaleOrderLine[],
) {
  return useQuery<SaleOrderLine[]>({
    queryKey: ["sale-order-lines", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/sale-order-lines", "Failed to fetch sale order lines"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePricelists(
  organizationId: bigint,
  initialData?: ProductPricelist[],
) {
  return useQuery<ProductPricelist[]>({
    queryKey: ["pricelists", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/pricelists", "Failed to fetch pricelists"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePricelistItems(
  organizationId: bigint,
  initialData?: ProductPricelistItem[],
) {
  return useQuery<ProductPricelistItem[]>({
    queryKey: ["pricelist-items", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/pricelist-items", "Failed to fetch pricelist items"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePickingBatches(
  organizationId: bigint,
  _initialData?: StockPickingBatch[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<StockPickingBatch[]>({
    ...companyScopedListQueryOptions(
      "picking-batches",
      organizationId,
      "Failed to fetch picking batches",
      companyId,
    ),
    enabled,
  })
}

export function useDeliveryCarriers(
  companyId: bigint,
  initialData?: DeliveryCarrier[],
  options?: { enabled?: boolean },
) {
  return useQuery<DeliveryCarrier[]>({
    queryKey: ["delivery-carriers", rqBigIntKey(companyId)],
    queryFn: () =>
      fetchQueryList(
        `/api/query/delivery-carriers?companyId=${encodeURIComponent(String(companyId))}`,
        "Failed to fetch delivery carriers",
      ),
    enabled: (options?.enabled ?? true) && companyId > 0n,
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useDeliveryPriceRules(
  companyId: bigint,
  initialData?: DeliveryPriceRule[],
  options?: { enabled?: boolean },
) {
  return useQuery<DeliveryPriceRule[]>({
    queryKey: ["delivery-price-rules", rqBigIntKey(companyId)],
    queryFn: () =>
      fetchQueryList(
        `/api/query/delivery-price-rules?companyId=${encodeURIComponent(String(companyId))}`,
        "Failed to fetch delivery price rules",
      ),
    enabled: (options?.enabled ?? true) && companyId > 0n,
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useShippingMethods(
  companyId: bigint,
  initialData?: ShippingMethod[],
  options?: { enabled?: boolean },
) {
  return useQuery<ShippingMethod[]>({
    queryKey: ["shipping-methods", rqBigIntKey(companyId)],
    queryFn: () =>
      fetchQueryList(
        `/api/query/shipping-methods?companyId=${encodeURIComponent(String(companyId))}`,
        "Failed to fetch shipping methods",
      ),
    enabled: (options?.enabled ?? true) && companyId > 0n,
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePosPaymentMethods(
  companyId: bigint,
  initialData?: PosPaymentMethod[],
  options?: { enabled?: boolean },
) {
  return useQuery<PosPaymentMethod[]>({
    queryKey: ["pos-payment-methods", rqBigIntKey(companyId)],
    queryFn: () =>
      fetchQueryList(
        `/api/query/pos-payment-methods?companyId=${encodeURIComponent(String(companyId))}`,
        "Failed to fetch POS payment methods",
      ),
    enabled: (options?.enabled ?? true) && companyId > 0n,
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePosLoyaltyPrograms(organizationId: bigint, initialData?: PosLoyaltyProgram[]) {
  return useQuery<PosLoyaltyProgram[]>({
    queryKey: ["pos-loyalty-programs", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/pos-loyalty-programs", "Failed to fetch loyalty programs"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function usePosLoyaltyCards(organizationId: bigint, initialData?: PosLoyaltyCard[]) {
  return useQuery<PosLoyaltyCard[]>({
    queryKey: ["pos-loyalty-cards", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/pos-loyalty-cards", "Failed to fetch loyalty cards"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useReturnOrders(organizationId: bigint, initialData?: ReturnOrder[]) {
  return useQuery<ReturnOrder[]>({
    ...returnOrdersQueryOptions(organizationId),
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useReturnOrderLines(organizationId: bigint, initialData?: ReturnOrderLine[]) {
  return useQuery<ReturnOrderLine[]>({
    queryKey: ["return-order-lines", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/return-order-lines", "Failed to fetch return order lines"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

export function useSaleCommissions(organizationId: bigint, initialData?: SaleCommission[]) {
  return useQuery<SaleCommission[]>({
    queryKey: ["sale-commissions", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/sale-commissions", "Failed to fetch sale commissions"),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Read-only list served by the authorized HTTP query path (`/api/query/sale-commission-plans`). */
export function useSaleCommissionPlans(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ["sale-commission-plans", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/sale-commission-plans", "Failed to read commission plans"),
    staleTime: 30_000,
  })
}

/** Read-only list served by the authorized HTTP query path (`/api/query/sale-commission-plan-splits`). */
export function useSaleCommissionPlanSplits(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ["sale-commission-plan-splits", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/sale-commission-plan-splits", "Failed to read commission plan splits"),
    staleTime: 30_000,
  })
}

/** Read-only list served by the authorized HTTP query path (`/api/query/sale-order-options`). */
export function useSaleOrderOptions(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ["sale-order-options", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/sale-order-options", "Failed to read optional products"),
    staleTime: 30_000,
  })
}

/** Server-bounded: `sale_order.state = ToApprove`. */
export function useSaleOrdersToApprove(organizationId: bigint, initialData?: SaleOrder[]) {
  return useQuery<SaleOrder[]>({
    queryKey: ["sale-orders-to-approve", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/sale-orders-to-approve",
        "Failed to fetch sale orders awaiting approval",
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}

/** Server-bounded: `sale_commission.state = accrued` (awaiting settle). */
export function useSaleCommissionsPending(organizationId: bigint, initialData?: SaleCommission[]) {
  return useQuery<SaleCommission[]>({
    queryKey: ["sale-commissions-pending", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/sale-commissions-pending",
        "Failed to fetch pending sale commissions",
      ),
    staleTime: 30_000,
    initialData: coalesceQueryInitialData(initialData),
  })
}
