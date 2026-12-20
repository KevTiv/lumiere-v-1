"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { encodeIdentity, stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch, type QueryRow } from "../../http"
import { invalidateResourceQueries } from "../../subscription-query"
import {
  identityHexForAssign,
  invalidateAuthModule,
  optionalStringField,
  timestampFromDatetime,
} from "./shared"

export type RecordPrivacyConsentInput = {
  contactId: ScalarId
  consentType: string
  granted: boolean
  ipAddress: string | null
  userAgent: string | null
  metadata: string | null
}

export type UpdateGoogleDriveCredentialsInput = {
  connectionId: ScalarId
  credentialsReference: string
}

export type UpdateWhatsappCredentialsInput = {
  accountId: ScalarId
  credentialsReference: string
  webhookSecretReference: string
}

function memberSetupMetadata(temporary: boolean, companyId: string, metadata: string | null): string | null {
  if (!temporary) return metadata
  if (!companyId.trim() || BigInt(companyId) <= 0n) throw new Error("Select a company for temporary setup access")
  if (metadata) throw new Error("Temporary setup access cannot replace other metadata")
  return "lumiere-platform-bootstrap-request-v1"
}

export function useCreateUserInvite(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const email = String(formData.email ?? "").trim()
      const roleIdRaw = formData.roleId ?? (formData.roleIds as unknown[])?.[0]
      if (!email) throw new Error("Email is required")
      if (roleIdRaw == null || String(roleIdRaw).trim() === "") {
        throw new Error("roleId is required")
      }
      const roleId = Number(String(roleIdRaw).trim())
      if (!Number.isFinite(roleId) || roleId <= 0) {
        throw new Error("roleId must be a positive number")
      }
      const r = await apiFetch("/api/auth/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          roleId,
          organizationId: Number(organizationId),
        }),
      })
      if (!r.ok) throw new Error("Failed to create user invite")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateUserProfile(_organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (params) => {
      // Profile/email truth lives in platform-control PostgreSQL. Keep the
      // session reducer out of this path so an authenticated client cannot
      // create a projection that diverges from the canonical profile.
      const r = await apiFetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: params.name,
          firstName: params.firstName,
          lastName: params.lastName,
          timezone: params.timezone,
          language: params.language ?? params.locale,
        }),
      })
      if (!r.ok) throw new Error("Failed to update user profile")
    },
    onSuccess: async () => {
      // Display preferences do not change roles, permissions or admission.
      // Refresh the account profile without fanning out authority requests.
      await qc.invalidateQueries({ queryKey: ["current-user-profile"] })
    },
  })
}

export function useUpdateOrgMemberRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      userOrgId: string | number | bigint
      roleName: string
    }
  >({
    mutationFn: async ({ userOrgId, roleName }) => {
      const { urlPath, init } = stdbBffCommandPost("update_org_member_role", { userOrgId: toScalarU64(userOrgId), roleName: roleName })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update org member role")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateUserOrganizationStatus(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      userOrgId: string | number | bigint
      isActive: boolean
      isDefault?: boolean
    }
  >({
    mutationFn: async ({ userOrgId, isActive, isDefault = false }) => {
      const { urlPath, init } = stdbBffCommandPost("update_user_organization_status", { userOrgId: toScalarU64(userOrgId), isActive: isActive, isDefault: isDefault })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update user organization status")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useRemoveUserFromOrganization(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, string | number | bigint>({
    mutationFn: async (userIdentity) => {
      const { urlPath, init } = stdbBffCommandPost("remove_user_from_organization", { userIdentity: identityHexForAssign(String(userIdentity)) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to remove user from organization")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateOrgMemberDetails(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      userOrgId: string | number | bigint
      params: QueryRow
    }
  >({
    mutationFn: async ({ userOrgId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_org_member_details", { userOrgId: toScalarU64(userOrgId), params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update org member details")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateUserEmail(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      email: string
      emailVerified: boolean
    }
  >({
    mutationFn: async ({ email, emailVerified }) => {
      // Email truth is platform-control data. The API deliberately ignores
      // client-supplied verification state and clears it until the provider
      // confirms the new address.
      const r = await apiFetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), emailVerified }),
      })
      if (!r.ok) throw new Error("Failed to update user email")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useCreateUserSession(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (sessionParams) => {
      const { urlPath, init } = stdbBffCommandPost("create_user_session", { params: stdbParamsToJson(sessionParams) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create user session")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useEndUserSession(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, string | number | bigint>({
    mutationFn: async (sessionId) => {
      const { urlPath, init } = stdbBffCommandPost("end_user_session", { sessionId: toScalarU64(sessionId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to end user session")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useRecordPrivacyConsent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, RecordPrivacyConsentInput>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("record_privacy_consent", {
        params: stdbParamsToJson({
          contactId: toScalarU64(params.contactId),
          consentType: params.consentType,
          granted: params.granted,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          metadata: params.metadata,
        }),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to record privacy consent")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
      await invalidateResourceQueries(qc, organizationId, ["privacy-consent"])
    },
  })
}

export function useUpdateGoogleDriveCredentials(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, UpdateGoogleDriveCredentialsInput>({
    mutationFn: async ({ connectionId, credentialsReference }) => {
      const { urlPath, init } = stdbBffCommandPost("update_google_drive_credentials", {
        connectionId: toScalarU64(connectionId),
        credentialsReference,
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update Google Drive credentials")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateWhatsappCredentials(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, UpdateWhatsappCredentialsInput>({
    mutationFn: async ({ accountId, credentialsReference, webhookSecretReference }) => {
      const { urlPath, init } = stdbBffCommandPost("update_whatsapp_credentials", {
        accountId: toScalarU64(accountId),
        params: stdbParamsToJson({
          credentialsReference,
          webhookSecretReference,
        }),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update WhatsApp credentials")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useAddOrgMember(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const params = {
        roleName: String(formData.roleName ?? "").trim(),
        companyId:
          formData.companyId != null && String(formData.companyId).trim() !== ""
            ? toScalarU64(formData.companyId as ScalarId)
            : null,
        jobTitle: optionalStringField(formData.jobTitle),
        departmentId:
          formData.departmentId != null && String(formData.departmentId).trim() !== ""
            ? toScalarU64(formData.departmentId as ScalarId)
            : null,
        employeeId: optionalStringField(formData.employeeId),
        isActive: formData.isActive !== false,
        isDefault: Boolean(formData.isDefault),
        metadata: memberSetupMetadata(
          formData.temporarySetupAccess === true,
          String(formData.companyId ?? ""),
          optionalStringField(formData.metadata),
        ),
      }
      const { urlPath, init } = stdbBffCommandPost("add_org_member", {
        userIdentity: encodeIdentity(identityHexForAssign(String(formData.userIdentity ?? ""))),
        params: stdbParamsToJson(params, "AddOrgMemberParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add organization member")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useAddUserToOrganization(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const params = {
        roleId: toScalarU64(formData.roleId as ScalarId),
        companyId:
          formData.companyId != null && String(formData.companyId).trim() !== ""
            ? toScalarU64(formData.companyId as ScalarId)
            : null,
        jobTitle: optionalStringField(formData.jobTitle),
        departmentId:
          formData.departmentId != null && String(formData.departmentId).trim() !== ""
            ? toScalarU64(formData.departmentId as ScalarId)
            : null,
        employeeId: optionalStringField(formData.employeeId),
        isActive: formData.isActive !== false,
        isDefault: Boolean(formData.isDefault),
        metadata: memberSetupMetadata(
          formData.temporarySetupAccess === true,
          String(formData.companyId ?? ""),
          optionalStringField(formData.metadata),
        ),
      }
      const { urlPath, init } = stdbBffCommandPost("add_user_to_organization", {
        userIdentity: encodeIdentity(identityHexForAssign(String(formData.userIdentity ?? ""))),
        params: stdbParamsToJson(params, "AddUserToOrganizationParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add user to organization")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

/** Direct reducer call for superuser onboarding (prefer `/api/auth/invite` in product UI). */
export function useCreateUserInviteReducer(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      roleId: string | number | bigint
      email: string
      tokenHash: string
      invitedBy: string
      expiresAt: unknown
    }
  >({
    mutationFn: async ({ roleId, email, tokenHash, invitedBy, expiresAt }) => {
      const { urlPath, init } = stdbBffCommandPost("create_user_invite", {
        roleId: toScalarU64(roleId),
        email: email.trim(),
        tokenHash,
        invitedBy: identityHexForAssign(invitedBy),
        expiresAt: timestampFromDatetime(expiresAt),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create user invite")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}
