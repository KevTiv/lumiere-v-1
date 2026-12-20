"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorSales } from "@lumiere/api-client/response-error"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64 } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  ApplyOmnichannelAllocationParams,
  CreateSaleCommissionPlanParams,
  CreateSaleCommissionPlanSplitParams,
  CreateSaleContractParams,
  CreateSaleCpqConstraintParams,
  CreateSalesIntegrationIntentParams,
  RecordSalesIntegrationResultParams,
} from "@lumiere/stdb/types"
import { apiFetch, rqBigIntKey, type QueryRow } from "../../http"

export function useSettleSaleCommissions(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      commissionIds: Array<bigint | number | string>
      journalId: bigint | number | string
      expenseAccountId: bigint | number | string
      payableAccountId: bigint | number | string
      date?: Date | number | bigint
      reference?: string | null
      metadata?: string | null
    }
  >({
    mutationFn: async (input) => {
      const dateMicros =
        input.date instanceof Date
          ? BigInt(input.date.getTime()) * 1000n
          : input.date != null
            ? BigInt(input.date)
            : BigInt(Date.now()) * 1000n
      const encoded = stdbParamsToJson(
        {
          commissionIds: input.commissionIds.map((id) => toScalarU64(id)),
          journalId: toScalarU64(input.journalId),
          expenseAccountId: toScalarU64(input.expenseAccountId),
          payableAccountId: toScalarU64(input.payableAccountId),
          date: { microsSinceUnixEpoch: dateMicros },
          reference: input.reference ?? null,
          metadata: input.metadata ?? null,
        },
        "SettleSaleCommissionsParams",
      )
      const { urlPath, init } = stdbBffCommandPost("settle_sale_commissions", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["sale-commissions", k] })
      void qc.invalidateQueries({ queryKey: ["sale-commissions-pending", k] })
      void qc.invalidateQueries({ queryKey: ["account-moves", k] })
    },
  })
}

export function useCancelSaleCommission(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { commissionId: bigint | number | string }>({
    mutationFn: async ({ commissionId }) => {
      const { urlPath, init } = stdbBffCommandPost("cancel_sale_commission", { companyId: companyId, commissionId: toScalarU64(commissionId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["sale-commissions", k] })
      void qc.invalidateQueries({ queryKey: ["sale-commissions-pending", k] })
    },
  })
}

export function useAccrueSaleCommission(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { orderId: bigint | number | string; ratePercent: number }
  >({
    mutationFn: async ({ orderId, ratePercent }) => {
      const encoded = stdbParamsToJson(
        { ratePercent },
        "AccrueSaleCommissionParams",
      )
      const { urlPath, init } = stdbBffCommandPost("accrue_sale_commission", { orderId: toScalarU64(orderId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["sale-commissions", k] })
      void qc.invalidateQueries({ queryKey: ["sale-commissions-pending", k] })
    },
  })
}

export function useReverseSaleCommissionSettlement(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<void, Error, { commissionId: bigint | number | string }>({
    mutationFn: async ({ commissionId }) => {
      const { urlPath, init } = stdbBffCommandPost("reverse_sale_commission_settlement", { companyId: companyId, commissionId: toScalarU64(commissionId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ["sale-commissions", k] })
      void qc.invalidateQueries({ queryKey: ["sale-commissions-pending", k] })
      void qc.invalidateQueries({ queryKey: ["account-moves", k] })
    },
  })
}

export function useCreateSaleCommissionPlan(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreateSaleCommissionPlanParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        withCompanyScope(params as QueryRow, companyId),
        "CreateSaleCommissionPlanParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_sale_commission_plan", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useCreateSaleCommissionPlanSplit(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreateSaleCommissionPlanSplitParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        params as object,
        "CreateSaleCommissionPlanSplitParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_sale_commission_plan_split", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useCreateSaleContract(organizationId: bigint, companyId: bigint) {
  return useMutation<void, Error, CreateSaleContractParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        withCompanyScope(params as QueryRow, companyId),
        "CreateSaleContractParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_sale_contract", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useCreateSaleCpqConstraint(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreateSaleCpqConstraintParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        withCompanyScope(params as QueryRow, companyId),
        "CreateSaleCpqConstraintParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_sale_cpq_constraint", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useCreateSalesIntegrationIntent(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, CreateSalesIntegrationIntentParams>({
    mutationFn: async (params) => {
      const encoded = stdbParamsToJson(
        withCompanyScope(params as QueryRow, companyId),
        "CreateSalesIntegrationIntentParams",
      )
      const { urlPath, init } = stdbBffCommandPost("create_sales_integration_intent", { companyId: companyId, params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useRecordSalesIntegrationResult(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<
    void,
    Error,
    {
      intentId: bigint | number | string
      params: RecordSalesIntegrationResultParams
    }
  >({
    mutationFn: async ({ intentId, params }) => {
      const encoded = stdbParamsToJson(
        params as object,
        "RecordSalesIntegrationResultParams",
      )
      const { urlPath, init } = stdbBffCommandPost("record_sales_integration_result", { companyId: companyId, intentId: toScalarU64(intentId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}

export function useApplyOmnichannelAllocation(
  organizationId: bigint,
  companyId: bigint,
) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      orderId: bigint | number | string
      params: ApplyOmnichannelAllocationParams
    }
  >({
    mutationFn: async ({ orderId, params }) => {
      const encoded = stdbParamsToJson(
        params as object,
        "ApplyOmnichannelAllocationParams",
      )
      const { urlPath, init } = stdbBffCommandPost("apply_omnichannel_allocation", { companyId: companyId, orderId: toScalarU64(orderId), params: encoded })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ["sale-orders", rqBigIntKey(organizationId)],
      })
    },
  })
}

export function useScheduleSalesSlaEscalation(
  organizationId: bigint,
  companyId: bigint,
) {
  return useMutation<void, Error, { delaySecs: number }>({
    mutationFn: async ({ delaySecs }) => {
      const { urlPath, init } = stdbBffCommandPost("schedule_sales_sla_escalation", { companyId: companyId, delaySecs: delaySecs })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorSales(r))
    },
  })
}
