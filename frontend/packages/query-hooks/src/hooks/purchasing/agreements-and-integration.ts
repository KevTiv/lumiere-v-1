"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorPo } from "@lumiere/api-client/response-error"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import {
  encodeIdentity,
  encodeOptionalString,
  encodeOptionalU64,
  stdbParamsToJson,
} from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import {
  RELEASE_BLANKET_AFFECTS,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import { invalidateQueryResources } from "../workflow"
import {
  optTs,
  type CreateConsignmentAgreementParams,
  type CreatePurchaseBlanketOrderParams,
  type CreatePurchaseContractParams,
  type CreatePurchasingIntegrationIntentParams,
  type RecordPurchasingIntegrationResultParams,
  type ReleaseBlanketToPoParams,
  type SetCommodityPriceIndexParams,
  type SetPurchaseApprovalDelegateParams,
  type SetVendorRiskFlagParams,
  type UpsertVendorScorecardParams,
} from "./shared"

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
