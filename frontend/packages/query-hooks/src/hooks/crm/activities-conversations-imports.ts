"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorCrm } from "@lumiere/api-client/response-error"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  AppendCrmConversationMessageParams,
  CreateActivityParams,
  OpenCrmConversationParams,
  UpdateCrmConversationParams,
} from "@lumiere/stdb/types"
import { apiFetch, fetchQueryList, rqBigIntKey } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import { resolveCompletedActivityEffect } from "../crm-activity-completion"
import { finalizeCreateActivityParams } from "../crm-params-merge"
import { resolveImportCommitEffect, sha256Hex } from "../form-import-effect"
import type { CanonicalRecordRef } from "../operation-effect"

export function useCreateActivity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateActivityParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateActivityParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_activity", { params: stdbParamsToJson(merged, "CreateActivityParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create activity")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["activities"]),
  })
}

export function useCompleteActivity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, ScalarId>({
    mutationFn: async (activityId) => {
      const id = toScalarU64(activityId)
      const { urlPath, init } = stdbBffCommandPost("complete_activity", { activityId: id })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorCrm(r))
      const rows = await fetchQueryList("/api/query/activities", "Failed to read activity")
      const effect = resolveCompletedActivityEffect(rows, organizationId, id)
      if (!effect) throw new Error("Activity did not read back as done")
      return effect
    },
    onSettled: async () => {
      // Completing an activity also releases its future blocks. Calendar reads are
      // HTTP-only even when CRM subscriptions are active, so recheck both after
      // any uncertain write/readback as well as a confirmed completion.
      invalidateResourceQueries(qc, organizationId, ["activities"])
      await Promise.all(["calendar-events", "activities"].map((resource) =>
        qc.invalidateQueries({ queryKey: [resource, rqBigIntKey(organizationId), "calendar-workspace"] }),
      ))
    },
  })
}

export function useImportContactCsv(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const digest = await sha256Hex(csvData)
      const { urlPath, init } = stdbBffCommandPost("import_contact_csv", { csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorCrm(res))
      const jobs = await fetchQueryList("/api/query/import-jobs", "Failed to read the contact import job")
      const receipt = resolveImportCommitEffect(jobs, organizationId, "contact", digest)
      if (!receipt) throw new Error("Cannot verify the submitted contact import job")
      return receipt
    },
    onSuccess: () =>
      void invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useImportLeadCsv(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_lead_csv", { csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorCrm(res))
    },
    onSuccess: () =>
      void invalidateResourceQueries(qc, organizationId, ["leads"]),
  })
}

export function useImportOpportunityCsv(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_opportunity_csv", { csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorCrm(res))
    },
    onSuccess: () =>
      void invalidateResourceQueries(qc, organizationId, ["opportunities"]),
  })
}

export function useCrmCsvImportMutations(organizationId: bigint) {
  return {
    importContact: useImportContactCsv(organizationId),
    importLead: useImportLeadCsv(organizationId),
    importOpportunity: useImportOpportunityCsv(organizationId),
  }
}

export function useOpenCrmConversation(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, OpenCrmConversationParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("open_crm_conversation", { params: stdbParamsToJson(params as object, "OpenCrmConversationParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to open CRM conversation")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["crm-conversations"]),
  })
}

export function useAppendCrmConversationMessage(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { conversationId: ScalarId; params: AppendCrmConversationMessageParams }
  >({
    mutationFn: async ({ conversationId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("append_crm_conversation_message", { conversationId: toScalarU64(conversationId), params: stdbParamsToJson(params as object, "AppendCrmConversationMessageParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to append conversation message")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["crm-conversation-messages"])
      void invalidateResourceQueries(qc, organizationId, ["crm-conversations"])
    },
  })
}

export function useUpdateCrmConversation(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { conversationId: ScalarId; params: UpdateCrmConversationParams }
  >({
    mutationFn: async ({ conversationId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_crm_conversation", { conversationId: toScalarU64(conversationId), params: stdbParamsToJson(params as object, "UpdateCrmConversationParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update CRM conversation")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["crm-conversations"]),
  })
}
