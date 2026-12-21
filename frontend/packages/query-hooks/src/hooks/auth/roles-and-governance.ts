"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toCreateAuditRuleParams } from "@lumiere/erp-shared/settings-create-params"
import { encodeIdentity, stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch, fetchQueryList, rqBigIntKey, type QueryRow } from "../../http"
import { dispatchNamedOperation } from "../../operation-dispatch"
import {
  resolveActiveRoleAssignmentEffect,
  resolveRevokedRoleAssignmentEffect,
} from "../auth-role-assignment"
import type { CanonicalRecordRef } from "../operation-effect"
import {
  authResponseError,
  identityHexForAssign,
  invalidateAuthModule,
  optionalStringField,
  type SettingsUserRecord,
} from "./shared"

export type AssignRoleParamsInput = {
  expiresAtMicros: bigint | number | string | null
  metadata: string | null
}

/** Mirrors `LogAuditEventParams` — callers supply every field (use `null` / `[]` where the reducer allows none). */
export type LogAuditEventInput = {
  companyId: bigint | number | string | null
  tableName: string
  recordId: ScalarId
  action: string
  oldValues: string | null
  newValues: string | null
  changedFields: string[]
  sessionId: bigint | number | string | null
  ipAddress: string | null
  userAgent: string | null
  metadata: string | null
}

export type GrantFieldPermissionInput = {
  roleId: string | number | bigint
  resource: string
  action?: "Read" | "Write"
  allowedFields: string[]
}

export function useCreateRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const params = {
        name: String(formData.name ?? ""),
        description: formData.description ? String(formData.description) : null,
        parentId: formData.parentId ?? null,
        permissions: Array.isArray(formData.permissions)
          ? formData.permissions.map((entry) => String(entry))
          : [],
        isActive: formData.isActive !== false,
        metadata:
          formData.metadata != null && String(formData.metadata).trim() !== ""
            ? String(formData.metadata)
            : null,
      }
      const { urlPath, init } = stdbBffCommandPost("create_role", { params: stdbParamsToJson(params, "CreateRoleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create role")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { roleId: string | number | bigint; params: QueryRow }
  >({
    mutationFn: async ({ roleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_role", { roleId: toScalarU64(roleId), params: stdbParamsToJson(params, "UpdateRoleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw await authResponseError(r, "Failed to update role")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useSetMemberAccess(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, {
    user: SettingsUserRecord; primaryRoleId: string; roleIds: string[]; isActive: boolean; jobTitle?: string
  }>({
    mutationFn: async ({ user, primaryRoleId, roleIds, isActive, jobTitle }) => {
      if (user.accessRevision == null) throw new Error("Reload users before changing member access")
      await dispatchNamedOperation("set_member_access", {
        userIdentity: encodeIdentity(user.id),
        params: stdbParamsToJson({
          primary_role_id: toScalarU64(primaryRoleId),
          additional_role_ids: roleIds.filter((id) => id !== primaryRoleId).map(toScalarU64),
          expected_primary_role_id: toScalarU64(user.primaryRoleId),
          expected_role_ids: user.roles.map(toScalarU64),
          expected_access_revision: toScalarU64(user.accessRevision),
          expected_is_active: user.status === "active", is_active: isActive,
          job_title: jobTitle ?? null,
        }, "SetMemberAccessParams"),
      }, "Failed to update member access")
    },
    onSuccess: () => invalidateAuthModule(qc, organizationId),
  })
}

export function useAssignRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    CanonicalRecordRef,
    Error,
    {
      userIdentity: string
      roleId: string | number | bigint
      params: AssignRoleParamsInput
    }
  >({
    mutationFn: async ({ userIdentity, roleId, params }) => {
      const role = toScalarU64(roleId)
      const { urlPath, init } = stdbBffCommandPost("assign_role", {
        userIdentity: encodeIdentity(userIdentity),
        roleId: role,
        params: stdbParamsToJson({
          expiresAtMicros:
            params.expiresAtMicros != null && String(params.expiresAtMicros).trim() !== ""
              ? toScalarU64(params.expiresAtMicros as ScalarId)
              : null,
          metadata: params.metadata,
        }),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to assign role")
      const rows = await fetchQueryList("/api/query/user-role-assignment", "Failed to read role assignment")
      const effect = resolveActiveRoleAssignmentEffect(rows, organizationId, userIdentity, role)
      if (!effect) throw new Error("Role assignment did not read back as active")
      return effect
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useRevokeRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, { assignmentId: string | number | bigint }>({
    mutationFn: async ({ assignmentId }) => {
      const id = toScalarU64(assignmentId)
      const { urlPath, init } = stdbBffCommandPost("revoke_role", { assignmentId: id })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to revoke role")
      const rows = await fetchQueryList("/api/query/user-role-assignment", "Failed to read role assignment")
      const effect = resolveRevokedRoleAssignmentEffect(rows, organizationId, id)
      if (!effect) throw new Error("Role assignment did not read back as revoked")
      return effect
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useCreateAuditRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const params = toCreateAuditRuleParams(formData)
      const { urlPath, init } = stdbBffCommandPost("create_audit_rule", { params: stdbParamsToJson(params, "CreateAuditRuleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create audit rule")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateAuditRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { ruleId: string | number | bigint; params: QueryRow }
  >({
    mutationFn: async ({ ruleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_audit_rule", { ruleId: toScalarU64(ruleId), params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update audit rule")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useLogAuditEvent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LogAuditEventInput>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("log_audit_event", {
        params: stdbParamsToJson({
          companyId:
            params.companyId != null ? toScalarU64(params.companyId as ScalarId) : null,
          tableName: params.tableName,
          recordId: toScalarU64(params.recordId),
          action: params.action,
          oldValues: params.oldValues,
          newValues: params.newValues,
          changedFields: params.changedFields,
          sessionId:
            params.sessionId != null ? toScalarU64(params.sessionId as ScalarId) : null,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          metadata: params.metadata,
        }),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to log audit event")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useGrantFieldPermission(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, GrantFieldPermissionInput>({
    mutationFn: async ({ roleId, resource, action = "Read", allowedFields }) => {
      const params = {
        subject: { tag: "Role", value: toScalarU64(roleId) },
        resource: resource.trim(),
        action: { tag: action },
        allowed_fields: allowedFields,
      }
      const { urlPath, init } = stdbBffCommandPost("grant_field_permission", {
        params: stdbParamsToJson(params, "GrantFieldPermissionParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to grant field permission")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
      await qc.invalidateQueries({ queryKey: ["field-permissions", rqBigIntKey(organizationId)] })
    },
  })
}

export function useRevokeFieldPermission(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, string | number | bigint>({
    mutationFn: async (permissionId) => {
      const { urlPath, init } = stdbBffCommandPost("revoke_field_permission", {
        permissionId: toScalarU64(permissionId),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to revoke field permission")
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
      await qc.invalidateQueries({ queryKey: ["field-permissions", rqBigIntKey(organizationId)] })
    },
  })
}

export function useCreateSodConflictRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (formData) => {
      const permissionA = String(formData.permissionA ?? formData.permission_a ?? "").trim()
      const permissionB = String(formData.permissionB ?? formData.permission_b ?? "").trim()
      if (!permissionA || !permissionB) {
        throw new Error("Both permissions are required")
      }
      const params = {
        permission_a: permissionA,
        permission_b: permissionB,
        description: optionalStringField(formData.description),
        is_active: formData.isActive !== false,
        metadata: optionalStringField(formData.metadata),
      }
      const { urlPath, init } = stdbBffCommandPost("create_sod_conflict_rule", {
        params: stdbParamsToJson(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create SoD conflict rule")
    },
    onSuccess: async () => {
      const org = rqBigIntKey(organizationId)
      await Promise.all([
        invalidateAuthModule(qc, organizationId),
        qc.invalidateQueries({ queryKey: ["sod-conflict-rules", org] }),
      ])
    },
  })
}

export function useUpdateSodConflictRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { ruleId: bigint | number | string; params: QueryRow }>({
    mutationFn: async ({ ruleId, params: formData }) => {
      const optionField = <T,>(
        snake: string,
        camel: string,
        map: (raw: unknown) => T,
      ): { some: T } | { none: [] } => {
        if (!(snake in formData) && !(camel in formData)) return { none: [] }
        const raw = formData[snake] ?? formData[camel]
        if (raw === undefined) return { none: [] }
        return { some: map(raw) }
      }
      const params = {
        permission_a: optionField("permission_a", "permissionA", (v) => String(v).trim()),
        permission_b: optionField("permission_b", "permissionB", (v) => String(v).trim()),
        description: optionField("description", "description", (v) => {
          const s = v == null ? "" : String(v).trim()
          return s === "" ? null : s
        }),
        is_active: optionField("is_active", "isActive", (v) => Boolean(v)),
        metadata: optionField("metadata", "metadata", (v) => {
          const s = v == null ? "" : String(v).trim()
          return s === "" ? null : s
        }),
      }
      const { urlPath, init } = stdbBffCommandPost("update_sod_conflict_rule", {
        ruleId: toScalarU64(ruleId),
        params,
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update SoD conflict rule")
    },
    onSuccess: async () => {
      const org = rqBigIntKey(organizationId)
      await Promise.all([
        invalidateAuthModule(qc, organizationId),
        qc.invalidateQueries({ queryKey: ["sod-conflict-rules", org] }),
      ])
    },
  })
}

export function useGrantDelegatedAdminScope(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    { companyId: bigint | number | string; userIdentity: string; metadata?: string }
  >({
    mutationFn: async ({ companyId, userIdentity, metadata }) => {
      const { urlPath, init } = stdbBffCommandPost("grant_delegated_admin_scope", {
        companyId: toScalarU64(companyId),
        params: stdbParamsToJson({
          user_identity: identityHexForAssign(userIdentity),
          metadata: metadata ?? null,
        }),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to grant delegated admin scope")
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["delegated-admin-scopes", rqBigIntKey(organizationId)] })
    },
  })
}

export function useRevokeDelegatedAdminScope(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, bigint | number | string>({
    mutationFn: async (scopeId) => {
      const { urlPath, init } = stdbBffCommandPost("revoke_delegated_admin_scope", {
        scopeId: toScalarU64(scopeId),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to revoke delegated admin scope")
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["delegated-admin-scopes", rqBigIntKey(organizationId)] })
    },
  })
}
