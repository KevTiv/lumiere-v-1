"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  ConvertLeadParams,
  ConvertOpportunityParams,
  CreateAssignmentRuleParams,
  CreateCrmForecastSnapshotParams,
  CreateLeadLostReasonParams,
  CreateLeadParams,
  CreateLeadSourceParams,
  CreateOpportunityLineParams,
  CreateOpportunityParams,
  CreateOpportunityStageParams,
  UpdateAssignmentRuleParams,
  UpdateLeadAddressParams,
  UpdateLeadDetailsParams,
  UpdateLeadLostReasonParams,
  UpdateLeadRevenueParams,
  UpdateLeadSourceParams,
  UpdateOpportunityParams,
  UpdateOpportunityStageParams,
} from "@lumiere/stdb/types"
import { apiFetch, type QueryRow } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import {
  encodeUpdateLeadParams,
  finalizeCreateLeadParams,
  finalizeCreateOpportunityParams,
  finalizeUpdateLeadAddressParams,
  finalizeUpdateLeadDetailsParams,
  finalizeUpdateLeadRevenueParams,
  finalizeUpdateOpportunityParams,
  type UpdateLeadParams,
} from "../crm-params-merge"
import { useRecordCreationTransport } from "../record-creation-http"

type LeadPatch<P> = { leadId: ScalarId; params: Partial<P> }
type OpportunityPatch<P> = {
  opportunityId: ScalarId
  companyId?: ScalarId
  params: Partial<P>
}

export function useCreateLead(organizationId: bigint, options?: { companyId?: bigint }) {
  const qc = useQueryClient()
  const create = useRecordCreationTransport(organizationId, options?.companyId, "crm_lead")
  return useMutation<string, Error, Partial<CreateLeadParams>>({
    retry: false,
    mutationFn: async (params) => {
      const merged = finalizeCreateLeadParams(params)
      return create(JSON.stringify(stdbParamsToJson(merged, "CreateLeadParams")), merged.metadata, (metadata) => stdbBffCommandPost("create_lead", {
        params: stdbParamsToJson({ ...merged, metadata }, "CreateLeadParams"),
      }))
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

export function useUpdateOpportunity(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const defaultCompanyId = options?.companyId
  return useMutation<void, Error, OpportunityPatch<UpdateOpportunityParams>>({
    mutationFn: async ({ opportunityId, companyId, params }) => {
      const scopedCompanyId =
        companyId != null ? toScalarU64(companyId) : defaultCompanyId
      if (scopedCompanyId == null || scopedCompanyId === 0n) {
        throw new Error("Company scope required to update opportunity")
      }
      const { urlPath, init } = stdbBffCommandPost("update_opportunity", { companyId: scopedCompanyId, opportunityId: toScalarU64(opportunityId), params: stdbParamsToJson(finalizeUpdateOpportunityParams(params), "UpdateOpportunityParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update opportunity")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["opportunities"]),
  })
}

export function useCreateOpportunity(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const scopedCompanyId = options?.companyId
  const create = useRecordCreationTransport(organizationId, scopedCompanyId, "opportunity")
  return useMutation<string, Error, Partial<CreateOpportunityParams>>({
    retry: false,
    mutationFn: async (params) => {
      const finalized = finalizeCreateOpportunityParams(params)
      const scoped = withCompanyScope(
        finalized as unknown as QueryRow,
        scopedCompanyId,
      )
      return create(JSON.stringify(stdbParamsToJson(scoped as object, "CreateOpportunityParams")), finalized.metadata, (metadata) => stdbBffCommandPost("create_opportunity", {
        params: stdbParamsToJson({ ...scoped, metadata }, "CreateOpportunityParams"),
      }))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["opportunities"]),
  })
}

/**
 * Atomic lead patch (CRM-RI-004): replaces the details/address/revenue field
 * groups' three independent reducer calls with a single `update_lead` call.
 *
 * CRM-RI-003: `stdbParamsToJson` is called WITHOUT a `structName` here, unlike
 * the three legacy hooks below — passing one forces every `Option` field
 * absent from `params` to be filled with an explicit "none" tag, silently
 * turning "field not touched" into "clear this field" (the exact bug this
 * reducer exists to fix). Omitting `structName` lets an absent key mean
 * "unchanged" and an explicit `null` mean "clear", matching `useUpdateAccountGroup`.
 */
export function useUpdateLead(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead", { leadId: toScalarU64(leadId), params: encodeUpdateLeadParams(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadDetails(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadDetailsParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_details", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadDetailsParams(params), "UpdateLeadDetailsParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead details")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadAddress(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadAddressParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_address", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadAddressParams(params), "UpdateLeadAddressParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead address")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadRevenue(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadRevenueParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_revenue", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadRevenueParams(params), "UpdateLeadRevenueParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead revenue")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

export function useConvertLeadToCustomer(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { leadId: ScalarId; params: ConvertLeadParams }>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("convert_lead_to_customer", { leadId: toScalarU64(leadId), params: stdbParamsToJson(params, "ConvertLeadParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to convert lead")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["leads"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
      void invalidateResourceQueries(qc, organizationId, ["opportunities"])
    },
  })
}

export function useConvertOpportunityToSaleOrder(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const defaultCompanyId = options?.companyId
  return useMutation<
    void,
    Error,
    { opportunityId: ScalarId; params: ConvertOpportunityParams; companyId?: ScalarId }
  >({
    mutationFn: async ({ opportunityId, params, companyId }) => {
      const scopedCompanyId =
        companyId != null ? toScalarU64(companyId) : defaultCompanyId
      if (scopedCompanyId == null || scopedCompanyId === 0n) {
        throw new Error("Company scope required to convert opportunity")
      }
      const { urlPath, init } = stdbBffCommandPost("convert_opportunity_to_sale_order", {
        companyId: scopedCompanyId,
        opportunityId: toScalarU64(opportunityId),
        params: stdbParamsToJson(params, "ConvertOpportunityParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to convert opportunity to sale order")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["opportunities"])
      void invalidateResourceQueries(qc, organizationId, ["sale-orders"])
    },
  })
}

export function useCreateOpportunityLine(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const defaultCompanyId = options?.companyId
  return useMutation<
    void,
    Error,
    { opportunityId: ScalarId; params: CreateOpportunityLineParams; companyId?: ScalarId }
  >({
    mutationFn: async ({ opportunityId, params, companyId }) => {
      const scopedCompanyId =
        companyId != null ? toScalarU64(companyId) : defaultCompanyId
      if (scopedCompanyId == null || scopedCompanyId === 0n) {
        throw new Error("Company scope required to create opportunity line")
      }
      const { urlPath, init } = stdbBffCommandPost("create_opportunity_line", {
        companyId: scopedCompanyId,
        opportunityId: toScalarU64(opportunityId),
        params: stdbParamsToJson(params as object, "CreateOpportunityLineParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create opportunity line")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["opportunity-lines"])
      void invalidateResourceQueries(qc, organizationId, ["opportunities"])
    },
  })
}

export function useDeleteLead(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (leadId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_lead", { leadId: toScalarU64(leadId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete lead")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

export function useCreateOpportunityStage(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateOpportunityStageParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_opportunity_stage", { params: stdbParamsToJson(params as object, "CreateOpportunityStageParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create opportunity stage")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["opportunity-stages"]),
  })
}

export function useCreateLeadSource(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLeadSourceParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_lead_source", { params: stdbParamsToJson(params as object, "CreateLeadSourceParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create lead source")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["lead-sources"]),
  })
}

export function useUpdateOpportunityStage(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { stageId: ScalarId; params: UpdateOpportunityStageParams }
  >({
    mutationFn: async ({ stageId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_opportunity_stage", { stageId: toScalarU64(stageId), params: stdbParamsToJson(params as object, "UpdateOpportunityStageParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update opportunity stage")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["opportunity-stages"]),
  })
}

export function useUpdateLeadSource(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { sourceId: ScalarId; params: UpdateLeadSourceParams }
  >({
    mutationFn: async ({ sourceId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_source", { sourceId: toScalarU64(sourceId), params: stdbParamsToJson(params as object, "UpdateLeadSourceParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead source")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["lead-sources"]),
  })
}

export function useCreateLeadLostReason(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLeadLostReasonParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_lead_lost_reason", { params: stdbParamsToJson(params as object, "CreateLeadLostReasonParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create lead lost reason")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["lead-lost-reasons"]),
  })
}

export function useUpdateLeadLostReason(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { lostReasonId: ScalarId; params: UpdateLeadLostReasonParams }
  >({
    mutationFn: async ({ lostReasonId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_lost_reason", { lostReasonId: toScalarU64(lostReasonId), params: stdbParamsToJson(params as object, "UpdateLeadLostReasonParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update lead lost reason")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["lead-lost-reasons"]),
  })
}

export function useUpdateAssignmentRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { ruleId: ScalarId; params: UpdateAssignmentRuleParams }
  >({
    mutationFn: async ({ ruleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_assignment_rule", { ruleId: toScalarU64(ruleId), params: stdbParamsToJson(params as object, "UpdateAssignmentRuleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update assignment rule")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["assignment-rules"]),
  })
}

export function useCreateAssignmentRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateAssignmentRuleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_assignment_rule", { params: stdbParamsToJson(params as object, "CreateAssignmentRuleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create assignment rule")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["assignment-rules"]),
  })
}

export function useUpdateOpportunityPresence() {
  return useMutation<
    void,
    Error,
    // userName remains accepted for callers while identity is now derived by api-server.
    { opportunityId: ScalarId; userName?: string }
  >({
    mutationFn: async ({ opportunityId }) => {
      const { urlPath, init } = stdbBffCommandPost("update_opportunity_presence", {
        opportunityId: toScalarU64(opportunityId),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update opportunity presence")
    },
  })
}

export function useClearOpportunityPresence(_organizationId: bigint) {
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (opportunityId) => {
      const { urlPath, init } = stdbBffCommandPost("clear_opportunity_presence", { opportunityId: toScalarU64(opportunityId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to clear opportunity presence")
    },
  })
}

export function useCreateForecastSnapshot(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { companyId: ScalarId; params: CreateCrmForecastSnapshotParams }
  >({
    mutationFn: async ({ companyId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("create_forecast_snapshot", { companyId: toScalarU64(companyId), params: stdbParamsToJson(params as object, "CreateCrmForecastSnapshotParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create forecast snapshot")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["crm-forecast-snapshots"]),
  })
}

export function useRecomputeLeadScore(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (leadId) => {
      const { urlPath, init } = stdbBffCommandPost("recompute_lead_score", { leadId: toScalarU64(leadId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to recompute lead score")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["lead-scores"])
      void invalidateResourceQueries(qc, organizationId, ["lead-score-factors"])
    },
  })
}
