"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  CreateContactCategoryParams,
  CreateContactRelationshipParams,
  CreateContactSegmentParams,
  CreateContactTagParams,
  SetContactSegmentRulesParams,
  UpdateContactCategoryParams,
} from "@lumiere/stdb/types"
import { apiFetch } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import {
  finalizeCreateContactCategoryParams,
  finalizeCreateContactSegmentParams,
  finalizeCreateContactTagParams,
  finalizeUpdateContactCategoryParams,
} from "../crm-params-merge"

export function useCreateContactTag(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateContactTagParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateContactTagParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_contact_tag", { params: stdbParamsToJson(merged, "CreateContactTagParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create contact tag")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-tags"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

export function useCreateContactCategory(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateContactCategoryParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateContactCategoryParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_contact_category", { params: stdbParamsToJson(merged, "CreateContactCategoryParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create contact category")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contact-categories"]),
  })
}

export function useUpdateContactCategory(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { categoryId: ScalarId; params: Partial<UpdateContactCategoryParams> }
  >({
    mutationFn: async ({ categoryId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_category", { categoryId: toScalarU64(categoryId), params: stdbParamsToJson(finalizeUpdateContactCategoryParams(params)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update contact category")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contact-categories"]),
  })
}

export function useArchiveContactCategory(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (categoryId) => {
      const { urlPath, init } = stdbBffCommandPost("archive_contact_category", { categoryId: toScalarU64(categoryId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to archive contact category")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contact-categories"]),
  })
}

/**
 * Adds categories to a contact (CRM-RI-014). The backend exposes explicit
 * add/remove/replace/clear reducers rather than a single set-call — this
 * hook is the incremental "add" verb, mirroring `useAssignTagToContact`.
 * CRM-RI-013: assignment mutations change both the join table AND the
 * `contacts` read (which surfaces category membership on the contact row),
 * so both must be invalidated.
 */
export function useAddContactCategories(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { contactId: ScalarId; categoryIds: ScalarId[] }>({
    mutationFn: async ({ contactId, categoryIds }) => {
      const { urlPath, init } = stdbBffCommandPost("add_contact_categories", { contactId: toScalarU64(contactId), categoryIds: categoryIds.map(toScalarU64) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add contact categories")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-category-assignments"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

/** Removes categories from a contact (CRM-RI-014). See {@link useAddContactCategories} for invalidation rationale. */
export function useRemoveContactCategories(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { contactId: ScalarId; categoryIds: ScalarId[] }>({
    mutationFn: async ({ contactId, categoryIds }) => {
      const { urlPath, init } = stdbBffCommandPost("remove_contact_categories", { contactId: toScalarU64(contactId), categoryIds: categoryIds.map(toScalarU64) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to remove contact categories")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-category-assignments"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

/**
 * Replaces a contact's full category set in one call (CRM-RI-014). Use this
 * — not `add`/`remove` — whenever the UI submits a complete desired set
 * (e.g. a multi-select), since sending the full set through incremental
 * add/remove would require diffing client-side against server state.
 * See {@link useAddContactCategories} for invalidation rationale.
 */
export function useReplaceContactCategories(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { contactId: ScalarId; categoryIds: ScalarId[] }>({
    mutationFn: async ({ contactId, categoryIds }) => {
      const { urlPath, init } = stdbBffCommandPost("replace_contact_categories", { contactId: toScalarU64(contactId), categoryIds: categoryIds.map(toScalarU64) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to replace contact categories")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-category-assignments"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

/** Clears all categories from a contact (CRM-RI-014). See {@link useAddContactCategories} for invalidation rationale. */
export function useClearContactCategories(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (contactId) => {
      const { urlPath, init } = stdbBffCommandPost("clear_contact_categories", { contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to clear contact categories")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-category-assignments"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

export function useCreateContactSegment(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateContactSegmentParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateContactSegmentParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_contact_segment", { params: stdbParamsToJson(merged, "CreateContactSegmentParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create contact segment")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-segments"])
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
    },
  })
}

export function useAssignTagToContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { contactId: ScalarId; tagId: ScalarId; metadata?: string | null }>({
    mutationFn: async ({ contactId, tagId, metadata }) => {
      const { urlPath, init } = stdbBffCommandPost("assign_tag_to_contact", { contactId: toScalarU64(contactId), tagId: toScalarU64(tagId), metadata: metadata ?? null })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to assign tag")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useAddContactToSegment(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { segmentId: ScalarId; contactId: ScalarId }>({
    mutationFn: async ({ segmentId, contactId }) => {
      const { urlPath, init } = stdbBffCommandPost("add_contact_to_segment", { segmentId: toScalarU64(segmentId), contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add contact to segment")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useCreateContactRelationship(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateContactRelationshipParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_contact_relationship", { params: stdbParamsToJson(params as object, "CreateContactRelationshipParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create contact relationship")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-relationships"]),
  })
}

export function useEndContactRelationship(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (relationshipId) => {
      const { urlPath, init } = stdbBffCommandPost("end_contact_relationship", { relationshipId: toScalarU64(relationshipId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to end contact relationship")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-relationships"]),
  })
}

export function useSetContactSegmentRules(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { segmentId: ScalarId; params: SetContactSegmentRulesParams }
  >({
    mutationFn: async ({ segmentId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("set_contact_segment_rules", { segmentId: toScalarU64(segmentId), params: stdbParamsToJson(params as object, "SetContactSegmentRulesParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to set segment rules")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-segment-rules"]),
  })
}

export function useEvaluateDynamicSegment(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (segmentId) => {
      const { urlPath, init } = stdbBffCommandPost("evaluate_dynamic_segment", { segmentId: toScalarU64(segmentId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to evaluate dynamic segment")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ["contact-segments"])
      void invalidateResourceQueries(qc, organizationId, ["segment-members"])
    },
  })
}

export function useRecomputeRelationshipInsights(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (contactId) => {
      const { urlPath, init } = stdbBffCommandPost("recompute_relationship_insights", { contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to recompute relationship insights")
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-relationship-insights"]),
  })
}
