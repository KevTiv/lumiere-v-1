"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorSales } from "@lumiere/api-client/response-error"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64 } from "@lumiere/erp-shared/u64"
import {
  CANCEL_RETURN_AFFECTS,
  CONFIRM_RETURN_AFFECTS,
  CREATE_RETURN_ORDER_AFFECTS,
  CREDIT_NOTE_FROM_RETURN_AFFECTS,
  EXCHANGE_FROM_RETURN_AFFECTS,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  CreateCreditNoteFromReturnOrderParams,
  CreateDeliveryCarrierParams,
  CreateDeliveryPriceRuleParams,
  CreateLoyaltyProgramParams,
  CreatePaymentMethodParams,
  CreatePickingBatchParams,
  CreatePricelistItemParams,
  CreatePricelistParams,
  CreateReturnOrderParams,
  CreateShippingMethodParams,
} from "@lumiere/stdb/types"
import { apiFetch, rqBigIntKey, type QueryRow } from "../../http"
import { invalidateQueryResources } from "../workflow"

type CreateCreditNoteFromReturnOrderInput = {
  returnOrderId: bigint | number | string
  params: CreateCreditNoteFromReturnOrderParams
}

function invalidateSalesLogistics(qc: ReturnType<typeof useQueryClient>, orgId: bigint, companyId: bigint) {
  const o = rqBigIntKey(orgId)
  const c = rqBigIntKey(companyId)
  void qc.invalidateQueries({ queryKey: ["delivery-carriers", c] })
  void qc.invalidateQueries({ queryKey: ["delivery-price-rules", c] })
  void qc.invalidateQueries({ queryKey: ["shipping-methods", c] })
  void qc.invalidateQueries({ queryKey: ["pos-payment-methods", c] })
  void qc.invalidateQueries({ queryKey: ["pos-loyalty-programs", o] })
  void qc.invalidateQueries({ queryKey: ["pos-loyalty-cards", o] })
}

export function useCreatePricelist(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePricelistParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object, "CreatePricelistParams")
      const { urlPath, init } = stdbBffCommandPost("create_pricelist", { params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create pricelist")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pricelists", rqBigIntKey(organizationId)] }),
  })
}

export function useUpdatePricelist(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: {
      pricelistId: bigint | number | string
      name?: string
      currencyId?: bigint | number | string
      discountPolicy?: string
      isActive?: boolean
    }) => {
      const discountPolicy = params.discountPolicy
      if (
        discountPolicy != null &&
        discountPolicy !== "WithDiscount" &&
        discountPolicy !== "WithoutDiscount"
      ) {
        throw new Error("Invalid discount policy")
      }
      const { urlPath, init } = stdbBffCommandPost("update_pricelist", {
        pricelistId: params.pricelistId,
        name: params.name ?? null,
        currencyId: params.currencyId ?? null,
        discountPolicy: discountPolicy == null ? null : { tag: discountPolicy },
        isActive: params.isActive ?? null,
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update pricelist")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pricelists", rqBigIntKey(organizationId)] }),
  })
}

export function useCreatePricelistItem(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePricelistItemParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_pricelist_item", { params: stdbParamsToJson(params as object, "CreatePricelistItemParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create pricelist item")
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pricelists", rqBigIntKey(organizationId)] })
      qc.invalidateQueries({ queryKey: ["pricelist-items", rqBigIntKey(organizationId)] })
    },
  })
}

export function useDeletePricelist(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (pricelistId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("delete_pricelist", { pricelistId: pricelistId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete pricelist")
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pricelists", rqBigIntKey(organizationId)] })
      qc.invalidateQueries({ queryKey: ["pricelist-items", rqBigIntKey(organizationId)] })
    },
  })
}

export function useDeletePricelistItem(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (itemId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("delete_pricelist_item", { itemId: itemId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete pricelist item")
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pricelists", rqBigIntKey(organizationId)] })
      qc.invalidateQueries({ queryKey: ["pricelist-items", rqBigIntKey(organizationId)] })
    },
  })
}

export function useCreatePickingBatch(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePickingBatchParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(
        withCompanyScope(params as QueryRow, companyId),
        "CreatePickingBatchParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_picking_batch", { params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create picking batch")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picking-batches", rqBigIntKey(organizationId)] }),
  })
}

export function useStartPickingBatch(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (batchId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("start_picking_batch", { batchId: batchId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to start picking batch")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picking-batches", rqBigIntKey(organizationId)] }),
  })
}

export function useCompletePickingBatch(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (batchId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("complete_picking_batch", { batchId: batchId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to complete picking batch")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picking-batches", rqBigIntKey(organizationId)] }),
  })
}

export function useCancelPickingBatch(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (batchId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("cancel_picking_batch", { batchId: batchId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to cancel picking batch")
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picking-batches", rqBigIntKey(organizationId)] }),
  })
}

/** The one `create_return_order` invocation, shared by the mutation hook and the workflow action. */
export async function createReturnOrderCommand(companyId: bigint, params: CreateReturnOrderParams): Promise<void> {
  const json = stdbParamsToJson(params as object, "CreateReturnOrderParams")
  const { urlPath, init } = stdbBffCommandPost("create_return_order", { companyId: companyId, params: json })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create return order")
  }
}

export function useCreateReturnOrder(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateReturnOrderParams>({
    mutationFn: (params) => createReturnOrderCommand(companyId, params),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CREATE_RETURN_ORDER_AFFECTS),
  })
}

async function returnOrderCommand(
  reducer: "confirm_return_order" | "cancel_return_order" | "create_exchange_order_from_return",
  companyId: bigint,
  returnOrderId: bigint | number | string,
  fallback: string,
): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, { companyId: companyId, returnOrderId: toScalarU64(returnOrderId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const confirmReturnOrderCommand = (companyId: bigint, returnOrderId: bigint | number | string) =>
  returnOrderCommand("confirm_return_order", companyId, returnOrderId, "Failed to confirm return order")
export const cancelReturnOrderCommand = (companyId: bigint, returnOrderId: bigint | number | string) =>
  returnOrderCommand("cancel_return_order", companyId, returnOrderId, "Failed to cancel return order")
export const createExchangeOrderFromReturnCommand = (companyId: bigint, returnOrderId: bigint | number | string) =>
  returnOrderCommand("create_exchange_order_from_return", companyId, returnOrderId, "Failed to create exchange order")

export async function createCreditNoteFromReturnOrderCommand(
  companyId: bigint,
  { returnOrderId, params }: CreateCreditNoteFromReturnOrderInput,
): Promise<void> {
  const encodedParams = stdbParamsToJson(
    {
      journalId: params.journalId,
      defaultIncomeAccountId: params.defaultIncomeAccountId,
      receivableLine: stdbParamsToJson(params.receivableLine as object, "AddAccountMoveLineParams"),
      incomeLine: stdbParamsToJson(params.incomeLine as object, "AddAccountMoveLineParams"),
      metadata: params.metadata,
    } as object,
    "CreateCreditNoteFromReturnOrderParams",
  )
  const { urlPath, init } = stdbBffCommandPost("create_credit_note_from_return_order", { companyId: companyId, returnOrderId: toScalarU64(returnOrderId), params: encodedParams })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to create credit note")
}

export function useConfirmReturnOrder(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (returnOrderId: bigint | number | string) => confirmReturnOrderCommand(companyId, returnOrderId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CONFIRM_RETURN_AFFECTS),
  })
}

export function useCancelReturnOrder(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (returnOrderId: bigint | number | string) => cancelReturnOrderCommand(companyId, returnOrderId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CANCEL_RETURN_AFFECTS),
  })
}

export function useCreateExchangeOrderFromReturn(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (returnOrderId: bigint | number | string) => createExchangeOrderFromReturnCommand(companyId, returnOrderId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, EXCHANGE_FROM_RETURN_AFFECTS),
  })
}

export function useCreateCreditNoteFromReturnOrder(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateCreditNoteFromReturnOrderInput>({
    mutationFn: (input) => createCreditNoteFromReturnOrderCommand(companyId, input),
    onSuccess: () => invalidateQueryResources(qc, organizationId, CREDIT_NOTE_FROM_RETURN_AFFECTS),
  })
}

export function useImportSaleOrderCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_sale_order_csv", { companyId: companyId, csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorSales(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ["sale-orders", k] })
    },
  })
}

export function useImportSaleOrderLineCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_sale_order_line_csv", { companyId: companyId, csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorSales(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ["sale-order-lines", k] })
    },
  })
}

export function useSalesCsvImportMutations(organizationId: bigint, companyId: bigint) {
  return {
    importSaleOrder: useImportSaleOrderCsv(organizationId, companyId),
    importSaleOrderLine: useImportSaleOrderLineCsv(organizationId, companyId),
  }
}

export function useCreateDeliveryCarrier(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateDeliveryCarrierParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object)
      const { urlPath, init } = stdbBffCommandPost("create_delivery_carrier", { companyId: companyId, params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create delivery carrier")
    },
    onSuccess: () => invalidateSalesLogistics(qc, organizationId, companyId),
  })
}

export function useCreateDeliveryPriceRule(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateDeliveryPriceRuleParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object)
      const { urlPath, init } = stdbBffCommandPost("create_delivery_price_rule", { companyId: companyId, params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create delivery price rule")
    },
    onSuccess: () => invalidateSalesLogistics(qc, organizationId, companyId),
  })
}

export function useCreateShippingMethod(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateShippingMethodParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object)
      const { urlPath, init } = stdbBffCommandPost("create_shipping_method", { companyId: companyId, params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create shipping method")
    },
    onSuccess: () => invalidateSalesLogistics(qc, organizationId, companyId),
  })
}

export function useCreatePaymentMethod(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreatePaymentMethodParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object)
      const { urlPath, init } = stdbBffCommandPost("create_payment_method", { companyId: companyId, params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create payment method")
    },
    onSuccess: () => invalidateSalesLogistics(qc, organizationId, companyId),
  })
}

export function useCreateLoyaltyProgram(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLoyaltyProgramParams>({
    mutationFn: async (params) => {
      const json = stdbParamsToJson(params as object)
      const { urlPath, init } = stdbBffCommandPost("create_loyalty_program", { params: json })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create loyalty program")
    },
    onSuccess: () => {
      invalidateSalesLogistics(qc, organizationId, companyId)
    },
  })
}

export function useCreateLoyaltyCard(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { partnerId: bigint | number | string | null; programId: bigint | number | string; code: string; points: number }
  >({
    mutationFn: async ({ partnerId, programId, code, points }) => {
      const { urlPath, init } = stdbBffCommandPost("create_loyalty_card", { partnerId: partnerId === null || partnerId === "" ? null : toScalarU64(partnerId), programId: toScalarU64(programId), code: code, points: points })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create loyalty card")
    },
    onSuccess: () => invalidateSalesLogistics(qc, organizationId, companyId),
  })
}
