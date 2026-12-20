"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorCrm } from "@lumiere/api-client/response-error"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  AssignContactRoleParams,
  ContactVerificationState,
  CreateContactIdentityParams,
  CreateContactParams,
  EndContactRoleParams,
  MergeContactsParams,
  UpdateContactCoreParams,
  UpdateContactIdentityParams,
} from "@lumiere/stdb/types"
import { apiFetch, type QueryRow } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import {
  finalizeCreateContactParams,
  finalizeUpdateContactAddressParams,
  finalizeUpdateContactBusinessParams,
  finalizeUpdateContactDetailsParams,
  finalizeUpdateContactParams,
  type UpdateContactAddressParams,
  type UpdateContactBusinessParams,
  type UpdateContactDetailsParams,
} from "../crm-params-merge"
import { useRecordCreationTransport } from "../record-creation-http"

type ContactPatch<P> = { contactId: ScalarId; params: Partial<P> }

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
        finalized as unknown as QueryRow,
        scopedCompanyId,
      )
      return create(JSON.stringify(stdbParamsToJson(scoped as object, "CreateContactParams")), finalized.metadata, (metadata) => stdbBffCommandPost("create_contact", {
        params: stdbParamsToJson({ ...scoped, metadata }, "CreateContactParams"),
      }))
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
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

export function useUpdateContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactCoreParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactParams(params), "UpdateContactCoreParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update contact")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useUpdateContactAddress(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactAddressParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_address", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactAddressParams(params)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update contact address")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useUpdateContactBusiness(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ContactPatch<UpdateContactBusinessParams>>({
    mutationFn: async ({ contactId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_contact_business", { contactId: toScalarU64(contactId), params: stdbParamsToJson(finalizeUpdateContactBusinessParams(params)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update contact business")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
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
      if (!r.ok) throw new Error("Failed to update contact details")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
  })
}

export function useDeleteContact(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (contactId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_contact", { contactId: toScalarU64(contactId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete contact")
    },
    onSuccess: () => invalidateResourceQueries(qc, organizationId, ["contacts"]),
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
      void invalidateResourceQueries(qc, organizationId, ["contacts"]),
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
      void invalidateResourceQueries(qc, organizationId, ["contacts"])
      void invalidateResourceQueries(qc, organizationId, ["leads"])
      void invalidateResourceQueries(qc, organizationId, ["opportunities"])
      void invalidateResourceQueries(qc, organizationId, ["sale-orders"])
      void invalidateResourceQueries(qc, organizationId, ["activities"])
      void invalidateResourceQueries(qc, organizationId, ["contact-phone-identities"])
      void invalidateResourceQueries(qc, organizationId, ["contact-role-assignments"])
      void invalidateResourceQueries(qc, organizationId, ["contact-relationships"])
      void invalidateResourceQueries(qc, organizationId, ["crm-conversations"])
      void invalidateResourceQueries(qc, organizationId, ["contact-relationship-insights"])
      void invalidateResourceQueries(qc, organizationId, ["contact-segments"])
    },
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
