"use client"

/**
 * CRM hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the CRM module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */


import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from "@lumiere/erp-session"

import { apiFetch, fetchQueryList, rqBigIntKey, type QueryRows } from "../http"
import { invalidateResourceQueries, useSubscriptionAwareQuery } from "../subscription-query"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type { QueryRowFor } from "@lumiere/stdb/query-row-map"
import type {
  Activity,
  Contact,
  ContactTag,
  ContactSegment,
  Lead,
  Opportunity,
  OpportunityStage,
  ConvertLeadParams,
  ConvertOpportunityParams,
  CreateActivityParams,
  CreateAssignmentRuleParams,
  CreateContactCategoryParams,
  CreateContactSegmentParams,
  CreateContactTagParams,
  CreateContactParams,
  CreateContactRelationshipParams,
  CreateCrmForecastSnapshotParams,
  AppendCrmConversationMessageParams,
  OpenCrmConversationParams,
  SetContactSegmentRulesParams,
  UpdateCrmConversationParams,
  CreateLeadParams,
  CreateLeadLostReasonParams,
  CreateLeadSourceParams,
  CreateOpportunityLineParams,
  CreateOpportunityParams,
  CreateOpportunityStageParams,
  UpdateAssignmentRuleParams,
  UpdateContactCategoryParams,
  UpdateContactCoreParams,
  UpdateLeadAddressParams,
  UpdateLeadDetailsParams,
  UpdateLeadLostReasonParams,
  UpdateLeadRevenueParams,
  UpdateLeadSourceParams,
  UpdateOpportunityParams,
  UpdateOpportunityStageParams,
  MergeContactsParams,
  AssignContactRoleParams,
  CreateContactIdentityParams,
  EndContactRoleParams,
  UpdateContactIdentityParams,
  ContactVerificationState,
} from "@lumiere/stdb/types"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import type { CanonicalRecordRef } from "./operation-effect"
import { resolveCompletedActivityEffect } from "./crm-activity-completion"
import { useRecordCreationTransport } from "./record-creation-http"
import { fetchOrganizationUserProfiles } from "./auth"

import {
  finalizeCreateActivityParams,
  finalizeCreateContactCategoryParams,
  finalizeCreateContactParams,
  finalizeCreateContactSegmentParams,
  finalizeCreateContactTagParams,
  finalizeCreateLeadParams,
  finalizeCreateOpportunityParams,
  finalizeUpdateContactAddressParams,
  finalizeUpdateContactBusinessParams,
  finalizeUpdateContactCategoryParams,
  finalizeUpdateContactDetailsParams,
  finalizeUpdateContactParams,
  finalizeUpdateLeadAddressParams,
  finalizeUpdateLeadDetailsParams,
  encodeUpdateLeadParams,
  finalizeUpdateLeadRevenueParams,
  finalizeUpdateOpportunityParams,
  type UpdateContactAddressParams,
  type UpdateContactBusinessParams,
  type UpdateContactDetailsParams,
  type UpdateLeadParams,
} from "./crm-params-merge"

type ContactPatch<P> = { contactId: ScalarId; params: Partial<P> }
type LeadPatch<P> = { leadId: ScalarId; params: Partial<P> }
type OpportunityPatch<P> = {
  opportunityId: ScalarId
  companyId?: ScalarId
  params: Partial<P>
}

// ── Reads ────────────────────────────────────────────────────────────────────

export function useLeads(
  organizationId: bigint,
  initialData?: Lead[],
) {
  return useSubscriptionAwareQuery('leads', organizationId, { initialData })
}

export function useOpportunities(
  organizationId: bigint,
  initialData?: Opportunity[],
) {
  return useSubscriptionAwareQuery('opportunities', organizationId, { initialData })
}

export function useOpportunityLines(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['opportunity-lines', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/opportunity-lines', 'Failed to fetch opportunity lines'),
    staleTime: 30_000,
    initialData,
  })
}

export function useOpportunityStages(
  organizationId: bigint,
  initialData?: OpportunityStage[],
) {
  return useSubscriptionAwareQuery('opportunity-stages', organizationId, {
    initialData,
    staleTime: 60_000,
  })
}

export function useContacts(
  organizationId: bigint,
  initialData?: Contact[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery('contacts', organizationId, { initialData, scopeKey })
}

/** Phone, WhatsApp, and mobile-money identities for CRM contacts. */
export function useContactPhoneIdentities(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-phone-identities">[],
) {
  return useSubscriptionAwareQuery("contact-phone-identities", organizationId, {
    initialData,
  })
}

/** Explicit commercial and operational roles assigned to CRM contacts. */
export function useContactRoleAssignments(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-role-assignments">[],
) {
  return useSubscriptionAwareQuery("contact-role-assignments", organizationId, {
    initialData,
  })
}

export function useContactTags(
  organizationId: bigint,
  initialData?: ContactTag[],
) {
  return useQuery<ContactTag[]>({
    queryKey: ['contact-tags', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/contact-tags', 'Failed to fetch contact tags'),
    staleTime: 30_000,
    initialData,
  })
}

export function useContactCategories(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['contact-categories', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/contact-categories', 'Failed to fetch contact categories'),
    staleTime: 30_000,
    initialData,
  })
}

export function useContactSegments(
  organizationId: bigint,
  initialData?: ContactSegment[],
) {
  return useQuery<ContactSegment[]>({
    queryKey: ['contact-segments', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/contact-segments', 'Failed to fetch contact segments'),
    staleTime: 30_000,
    initialData,
  })
}

export function useActivities(
  organizationId: bigint,
  initialData?: Activity[],
) {
  return useSubscriptionAwareQuery('activities', organizationId, { initialData })
}

export function useUsers(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  const session = useErpSession()
  const orgKey = rqBigIntKey(organizationId)
  const enabled =
    !!session.identity &&
    session.identity !== 'unknown' &&
    organizationId > 0n &&
    orgKey === String(session.organizationId)

  return useQuery<QueryRows>({
    queryKey: ['users', orgKey, enabled ? session.identity : null],
    queryFn: () => fetchOrganizationUserProfiles(),
    enabled,
    retry: (failureCount, error) => {
      const status = 'status' in error ? error.status : undefined
      if (status === 401 || status === 403) return false
      return failureCount < 3
    },
    staleTime: 60_000,
    initialData: enabled ? initialData : undefined,
  })
}

// ── Mutations ────────────────────────────────────────────────────────────────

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
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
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
      invalidateResourceQueries(qc, organizationId, ['opportunities']),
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
        finalized as unknown as Record<string, unknown>,
        scopedCompanyId,
      )
      return create(JSON.stringify(stdbParamsToJson(scoped as object, "CreateOpportunityParams")), finalized.metadata, (metadata) => stdbBffCommandPost("create_opportunity", {
        params: stdbParamsToJson({ ...scoped, metadata }, "CreateOpportunityParams"),
      }))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ['opportunities']),
  })
}

export function useCreateContact(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const scopedCompanyId = options?.companyId
  const create = useRecordCreationTransport(organizationId, scopedCompanyId, "contact")
  return useMutation<string, Error, Partial<CreateContactParams>>({
    retry: false,
    mutationFn: async (params) => {
      const finalized = finalizeCreateContactParams(params)
      const scoped = withCompanyScope(
        finalized as unknown as Record<string, unknown>,
        scopedCompanyId,
      )
      return create(JSON.stringify(stdbParamsToJson(scoped as object, "CreateContactParams")), finalized.metadata, (metadata) => stdbBffCommandPost("create_contact", {
        params: stdbParamsToJson({ ...scoped, metadata }, "CreateContactParams"),
      }))
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useCreateContactIdentity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateContactIdentityParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_contact_identity", { params: stdbParamsToJson(params, "CreateContactIdentityParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-phone-identities"]),
  })
}

export function useUpdateContactIdentity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { identityId: ScalarId; params: UpdateContactIdentityParams }
  >({
    mutationFn: async ({ identityId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_identity", { identityId: toScalarU64(identityId), params: stdbParamsToJson(params, "UpdateContactIdentityParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-phone-identities"]),
  })
}

export function useVerifyContactIdentity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { identityId: ScalarId; state: ContactVerificationState }
  >({
    mutationFn: async ({ identityId, state }) => {
      const { urlPath, init } = stdbBffCommandPost("verify_contact_identity", { identityId: toScalarU64(identityId), requestedState: state })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-phone-identities"]),
  })
}

export function useArchiveContactIdentity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (identityId) => {
      const { urlPath, init } = stdbBffCommandPost("archive_contact_identity", { identityId: toScalarU64(identityId) })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-phone-identities"]),
  })
}

export function useAssignContactRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, AssignContactRoleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("assign_contact_role", { params: stdbParamsToJson(params, "AssignContactRoleParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-role-assignments"]),
  })
}

export function useEndContactRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { assignmentId: ScalarId; params: EndContactRoleParams }
  >({
    mutationFn: async ({ assignmentId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("end_contact_role", { assignmentId: toScalarU64(assignmentId), params: stdbParamsToJson(params, "EndContactRoleParams") })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallErrorCrm(response))
    },
    onSuccess: () =>
      invalidateResourceQueries(qc, organizationId, ["contact-role-assignments"]),
  })
}

export function useCreateActivity(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateActivityParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateActivityParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_activity", { params: stdbParamsToJson(merged, "CreateActivityParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create activity')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['activities']),
  })
}

export function useUpdateContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactCoreParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactParams(params), "UpdateContactCoreParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update contact')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useUpdateContactAddress(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactAddressParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_address", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactAddressParams(params)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update contact address')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useUpdateContactBusiness(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactBusinessParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_business", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactBusinessParams(params)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update contact business')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function contactDetailsUpdateRequest(contactId: ScalarId, params: Partial<UpdateContactDetailsParams>) {
  const patch = finalizeUpdateContactDetailsParams(params)
  const fields = [
    "firstName", "lastName", "title", "emailSecondary", "fax", "website", "description", "color",
  ] as const satisfies readonly (keyof UpdateContactDetailsParams)[]
  // The released reducer uses Option<Option<String>>: outer none preserves
  // an untouched field; some(none) clears it; some(some(text)) replaces it.
  // HTTP structs require every outer Option, including untouched siblings.
  const encoded = Object.fromEntries(fields.map((field) => {
    const value = patch[field]
    return [field, value === undefined
      ? { none: [] }
      : { some: value === null ? { none: [] } : { some: value } }]
  }))
  return stdbBffCommandPost("update_contact_details", {
    contactId: toScalarU64(contactId),
    params: stdbParamsToJson(encoded),
  })
}

export function useUpdateContactDetails(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactDetailsParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = contactDetailsUpdateRequest(contactId, params)
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update contact details')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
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
      if (!r.ok) throw new Error('Failed to update lead')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadDetails(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadDetailsParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_details", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadDetailsParams(params), "UpdateLeadDetailsParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update lead details')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadAddress(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadAddressParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_address", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadAddressParams(params), "UpdateLeadAddressParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update lead address')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
  })
}

/** @deprecated Use {@link useUpdateLead}. Kept for backward compatibility with the still-registered reducer; no frontend code calls this anymore. */
export function useUpdateLeadRevenue(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LeadPatch<UpdateLeadRevenueParams>>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_lead_revenue", { leadId: toScalarU64(leadId), params: stdbParamsToJson(finalizeUpdateLeadRevenueParams(params), "UpdateLeadRevenueParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update lead revenue')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
  })
}

export function useCreateContactTag(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateContactTagParams>>({
    mutationFn: async (params) => {
      const merged = finalizeCreateContactTagParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_contact_tag", { params: stdbParamsToJson(merged, "CreateContactTagParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create contact tag')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-tags'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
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
      if (!r.ok) throw new Error('Failed to create contact category')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contact-categories']),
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
      if (!r.ok) throw new Error('Failed to update contact category')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contact-categories']),
  })
}

export function useArchiveContactCategory(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (categoryId) => {
      const { urlPath, init } = stdbBffCommandPost("archive_contact_category", { categoryId: toScalarU64(categoryId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to archive contact category')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contact-categories']),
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
      if (!r.ok) throw new Error('Failed to add contact categories')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-category-assignments'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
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
      if (!r.ok) throw new Error('Failed to remove contact categories')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-category-assignments'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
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
      if (!r.ok) throw new Error('Failed to replace contact categories')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-category-assignments'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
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
      if (!r.ok) throw new Error('Failed to clear contact categories')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-category-assignments'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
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
      if (!r.ok) throw new Error('Failed to create contact segment')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contact-segments'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
    },
  })
}

export function useConvertLeadToCustomer(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { leadId: ScalarId; params: ConvertLeadParams }>({
    mutationFn: async ({ leadId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("convert_lead_to_customer", { leadId: toScalarU64(leadId), params: stdbParamsToJson(params, "ConvertLeadParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to convert lead')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['leads'])
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
      void invalidateResourceQueries(qc, organizationId, ['opportunities'])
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
      if (!r.ok) throw new Error('Failed to convert opportunity to sale order')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['opportunities'])
      void invalidateResourceQueries(qc, organizationId, ['sale-orders'])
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
      if (!r.ok) throw new Error('Failed to create opportunity line')
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['opportunity-lines'])
      void invalidateResourceQueries(qc, organizationId, ['opportunities'])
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
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['leads']),
  })
}

export function useDeleteContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (contactId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_contact", { contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to delete contact')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useAssignTagToContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { contactId: ScalarId; tagId: ScalarId; metadata?: string | null }>({
    mutationFn: async ({ contactId, tagId, metadata }) => {
      const { urlPath, init } = stdbBffCommandPost("assign_tag_to_contact", { contactId: toScalarU64(contactId), tagId: toScalarU64(tagId), metadata: metadata ?? null })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to assign tag')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useAddContactToSegment(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { segmentId: ScalarId; contactId: ScalarId }>({
    mutationFn: async ({ segmentId, contactId }) => {
      const { urlPath, init } = stdbBffCommandPost("add_contact_to_segment", { segmentId: toScalarU64(segmentId), contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to add contact to segment')
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ['contacts']),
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
      invalidateResourceQueries(qc, organizationId, ['activities'])
      await Promise.all(['calendar-events', 'activities'].map(resource =>
        qc.invalidateQueries({ queryKey: [resource, rqBigIntKey(organizationId), 'calendar-workspace'] }),
      ))
    },
  })
}

// ── CSV imports (organization_id + csv_data) ─────────────────────────────────

import { responseErrorMessage as parseCallErrorCrm } from "@lumiere/api-client/response-error"
import { resolveImportCommitEffect, sha256Hex } from "./form-import-effect"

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
      void invalidateResourceQueries(qc, organizationId, ['contacts']),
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
      void invalidateResourceQueries(qc, organizationId, ['leads']),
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
      void invalidateResourceQueries(qc, organizationId, ['opportunities']),
  })
}

export function useFindDuplicateContacts(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (companyId) => {
      const { urlPath, init } = stdbBffCommandPost("find_duplicate_contacts", { companyId: toScalarU64(companyId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to scan for duplicate contacts")
    },
    onSuccess: () =>
      void invalidateResourceQueries(qc, organizationId, ['contacts']),
  })
}

export function useMergeContacts(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const defaultCompanyId = options?.companyId
  return useMutation<
    void,
    Error,
    { sourceContactId: ScalarId; targetContactId: ScalarId; companyId?: ScalarId }
  >({
    mutationFn: async ({ sourceContactId, targetContactId, companyId }) => {
      const scopedCompanyId =
        companyId != null ? toScalarU64(companyId) : defaultCompanyId
      if (scopedCompanyId == null || scopedCompanyId === 0n) {
        throw new Error("Company scope required to merge contacts")
      }
      const params: MergeContactsParams = {
        targetContactId: toScalarU64(targetContactId),
      }
      const { urlPath, init } = stdbBffCommandPost("merge_contacts", { companyId: scopedCompanyId, sourceContactId: toScalarU64(sourceContactId), params: stdbParamsToJson(params as object, "MergeContactsParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to merge contacts")
    },
    onSuccess: () => {
      void invalidateResourceQueries(qc, organizationId, ['contacts'])
      void invalidateResourceQueries(qc, organizationId, ['leads'])
      void invalidateResourceQueries(qc, organizationId, ['opportunities'])
      void invalidateResourceQueries(qc, organizationId, ['sale-orders'])
      void invalidateResourceQueries(qc, organizationId, ['activities'])
      void invalidateResourceQueries(qc, organizationId, ['contact-phone-identities'])
      void invalidateResourceQueries(qc, organizationId, ['contact-role-assignments'])
      void invalidateResourceQueries(qc, organizationId, ['contact-relationships'])
      void invalidateResourceQueries(qc, organizationId, ['crm-conversations'])
      void invalidateResourceQueries(qc, organizationId, ['contact-relationship-insights'])
      void invalidateResourceQueries(qc, organizationId, ['contact-segments'])
    },
  })
}

export function useCrmCsvImportMutations(organizationId: bigint) {
  return {
    importContact: useImportContactCsv(organizationId),
    importLead: useImportLeadCsv(organizationId),
    importOpportunity: useImportOpportunityCsv(organizationId),
  }
}

// ── Wave 1–2 CRM extensions ───────────────────────────────────────────────────

export function usePrivacyConsents(
  organizationId: bigint,
  initialData?: QueryRowFor<"privacy-consent">[],
) {
  return useSubscriptionAwareQuery("privacy-consent", organizationId, { initialData })
}

export function useContactRelationships(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-relationships">[],
) {
  return useSubscriptionAwareQuery("contact-relationships", organizationId, { initialData })
}

export function useOpportunityPresence(
  organizationId: bigint,
  initialData?: QueryRowFor<"opportunity-presence">[],
) {
  return useSubscriptionAwareQuery("opportunity-presence", organizationId, { initialData })
}

export function useCrmForecastSnapshots(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-forecast-snapshots">[],
) {
  return useSubscriptionAwareQuery("crm-forecast-snapshots", organizationId, { initialData })
}

export function useAssignmentRules(
  organizationId: bigint,
  initialData?: QueryRowFor<"assignment-rules">[],
) {
  return useSubscriptionAwareQuery("assignment-rules", organizationId, { initialData })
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

export function useUpdateContactParent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { companyId: ScalarId; contactId: ScalarId; parentId: ScalarId | null }
  >({
    mutationFn: async ({ companyId, contactId, parentId }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_parent", { companyId: toScalarU64(companyId), contactId: toScalarU64(contactId), parentId: parentId == null ? null : toScalarU64(parentId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update contact parent")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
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

export function useLeadSources(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-sources">[],
) {
  return useSubscriptionAwareQuery("lead-sources", organizationId, {
    initialData,
    staleTime: 60_000,
  })
}

export function useLeadLostReasons(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-lost-reasons">[],
) {
  return useSubscriptionAwareQuery("lead-lost-reasons", organizationId, {
    initialData,
    staleTime: 60_000,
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

// ── Deferred CRM foundations ──────────────────────────────────────────────────

export function useLeadScores(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-scores">[],
) {
  return useSubscriptionAwareQuery("lead-scores", organizationId, { initialData })
}

export function useLeadScoreFactors(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-score-factors">[],
) {
  return useSubscriptionAwareQuery("lead-score-factors", organizationId, { initialData })
}

export function useContactSegmentRules(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-segment-rules">[],
) {
  return useSubscriptionAwareQuery("contact-segment-rules", organizationId, { initialData })
}

export function useContactRelationshipInsights(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-relationship-insights">[],
) {
  return useSubscriptionAwareQuery("contact-relationship-insights", organizationId, {
    initialData,
  })
}

export function useCrmConversations(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-conversations">[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery("crm-conversations", organizationId, { initialData, scopeKey })
}

export function useCrmConversationMessages(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-conversation-messages">[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery("crm-conversation-messages", organizationId, {
    initialData,
    scopeKey,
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

// ── Types (re-exported so client components import from one place) ────────────
export type {
  Activity,
  Contact,
  ContactTag,
  ContactSegment,
  Lead,
  Opportunity,
  OpportunityStage,
  ConvertLeadParams,
  ConvertOpportunityParams,
  CreateActivityParams,
  CreateAssignmentRuleParams,
  CreateContactCategoryParams,
  CreateContactParams,
  CreateContactIdentityParams,
  CreateContactRelationshipParams,
  CreateContactSegmentParams,
  CreateContactTagParams,
  CreateCrmForecastSnapshotParams,
  AppendCrmConversationMessageParams,
  OpenCrmConversationParams,
  SetContactSegmentRulesParams,
  UpdateCrmConversationParams,
  CreateLeadParams,
  CreateLeadLostReasonParams,
  CreateLeadSourceParams,
  CreateOpportunityLineParams,
  CreateOpportunityParams,
  CreateOpportunityStageParams,
  UpdateAssignmentRuleParams,
  UpdateContactCategoryParams,
  UpdateContactCoreParams,
  UpdateContactIdentityParams,
  AssignContactRoleParams,
  EndContactRoleParams,
  UpdateLeadAddressParams,
  UpdateLeadDetailsParams,
  UpdateLeadLostReasonParams,
  UpdateLeadRevenueParams,
  UpdateLeadSourceParams,
  UpdateOpportunityParams,
  UpdateOpportunityStageParams,
} from '@lumiere/stdb/types'
