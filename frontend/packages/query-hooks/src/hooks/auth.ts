"use client"


/**
 * Auth hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the Auth module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */


/**
 * Auth hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the Auth module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */
import { stdbBffCommandPost } from "@lumiere/stdb/commands";
import { stdbBrowserQuery } from "@lumiere/stdb/browser-http"
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from '@lumiere/erp-session'

import { apiFetch, fetchQueryList, type QueryRows, rqBigIntKey } from "../http"
import { dispatchNamedOperation } from "../operation-dispatch"
import { invalidateResourceQueries } from "../subscription-query"
import { toCreateAuditRuleParams } from "@lumiere/erp-shared/settings-create-params"
import { encodeIdentity, stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import type { CanonicalRecordRef } from "./operation-effect"
import { resolveActiveRoleAssignmentEffect, resolveRevokedRoleAssignmentEffect, roleAssignmentExpiryMicros, roleAssignmentIsCurrent } from "./auth-role-assignment"
import type {
  AuditLog,
  AuditRule,
  DelegatedAdminScope,
  SodConflictRule,
  UserOrganization,
  UserRoleAssignment,
} from "@lumiere/stdb/types"

// ── Reads ────────────────────────────────────────────────────────────────────

export function useAuditLog(organizationId: bigint, initialData?: AuditLog[]) {
  return useQuery<AuditLog[]>({
    queryKey: ['audit-log', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/audit-log', 'Failed to fetch audit log'),
    enabled: organizationId > 0n,
    staleTime: 30_000,
    initialData,
  })
}

export function useAuditRules(organizationId: bigint, initialData?: AuditRule[]) {
  return useQuery<AuditRule[]>({
    queryKey: ['audit-rules', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/audit-rules', 'Failed to fetch audit rules'),
    staleTime: 30_000,
    initialData,
  })
}

/** Signed-in user's canonical profile (platform-control), for shell display. */
export interface CurrentUserProfile {
  email: string
  name: string
  firstName: string | null
  lastName: string | null
  timezone?: string
  language?: string
}

export function useCurrentUserProfile(enabled = true) {
  const { identity } = useErpSession()
  return useQuery<CurrentUserProfile>({
    queryKey: ['current-user-profile', identity],
    queryFn: async () => {
      const r = await apiFetch("/api/auth/profile")
      if (!r.ok) throw new Error('Failed to fetch user profile')
      const json = (await r.json()) as { data: CurrentUserProfile }
      return json.data
    },
    enabled,
    staleTime: 5 * 60_000,
  })
}

export function useUserSessions(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['user-sessions', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/user-sessions', 'Failed to fetch user sessions'),
    staleTime: 30_000,
    initialData,
  })
}

export function useUserInvites(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['user-invites', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/user-invites', 'Failed to fetch user invites'),
    staleTime: 30_000,
    initialData,
  })
}

function invalidateAuthModule(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  const org = rqBigIntKey(organizationId)
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['audit-log', org] }),
    qc.invalidateQueries({ queryKey: ['audit-rules', org] }),
    qc.invalidateQueries({ queryKey: ['user-sessions', org] }),
    qc.invalidateQueries({ queryKey: ['user-invites', org] }),
    qc.invalidateQueries({ queryKey: ['current-user-profile'] }),
    ...invalidateSettingsQueries(qc, organizationId),
  ])
}

function invalidateSettingsQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  const org = rqBigIntKey(organizationId)
  return [
    qc.invalidateQueries({ queryKey: ['settings-roles', org] }),
    qc.invalidateQueries({ queryKey: ['settings-users', org] }),
    qc.invalidateQueries({ queryKey: ['user-role-assignments', org] }),
    qc.invalidateQueries({ queryKey: ['user-organizations', org] }),
    qc.invalidateQueries({ queryKey: ['auth-access'] }),
    qc.invalidateQueries({
      queryKey: ['api-gateway', org, 'GET', '/v1/settings/roles'],
    }),
    qc.invalidateQueries({
      queryKey: ['api-gateway', org, 'GET', '/v1/settings/users'],
    }),
  ]
}

async function fetchSettingsList(path: string, errorMessage: string): Promise<QueryRows> {
  const r = await apiFetch(path)
  if (!r.ok) throw new Error(errorMessage)
  const json = (await r.json()) as unknown
  if (!json || typeof json !== 'object' || !('data' in json)) return []
  const raw = (json as { data: unknown }).data
  if (!Array.isArray(raw)) return []
  return raw.filter((row): row is QueryRows[number] => !!row && typeof row === 'object')
}

export async function collectSettingsRows(
  fetchPage: (offset: number, limit: number) => Promise<QueryRows>,
  pageSize = 100,
): Promise<QueryRows> {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) {
    throw new Error('pageSize must be a positive safe integer')
  }

  const rows: QueryRows = []
  for (let offset = 0; ; offset += pageSize) {
    const page = await fetchPage(offset, pageSize)
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

function pickField<T>(row: Record<string, unknown>, ...keys: string[]): T | undefined {
  for (const key of keys) {
    const value = row[key]
    if (value !== undefined && value !== null) return value as T
  }
  return undefined
}

function normalizeIdentityHex(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    return trimmed.replace(/^0x/i, '').toLowerCase()
  }
  if (value && typeof value === 'object') {
    const hex = pickField<unknown>(value as Record<string, unknown>, 'hex', 'Hex')
    if (hex != null) return normalizeIdentityHex(hex)
  }
  return String(value ?? '').trim().replace(/^0x/i, '').toLowerCase()
}

function identityHexForAssign(value: string): string {
  const normalized = normalizeIdentityHex(value)
  return normalized ? `0x${normalized}` : value.trim()
}

function scalarIdString(value: unknown): string {
  if (value == null) return ''
  return String(value)
}

function isoTimestamp(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
    return new Date(ms).toISOString()
  }
  if (value && typeof value === 'object') {
    const micros = pickField<number>(
      value as Record<string, unknown>,
      'microsSinceUnixEpoch',
      'micros_since_unix_epoch',
    )
    if (typeof micros === 'number' && Number.isFinite(micros)) {
      return new Date(Math.floor(micros / 1000)).toISOString()
    }
  }
  return new Date().toISOString()
}

const ROLE_UI_COLORS = ['blue', 'green', 'orange', 'red', 'purple', 'teal'] as const

function defaultRoleColor(id: string): (typeof ROLE_UI_COLORS)[number] {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash + id.charCodeAt(i)) % ROLE_UI_COLORS.length
  }
  return ROLE_UI_COLORS[hash] ?? 'blue'
}

function parseRoleMetadata(metadata: unknown): {
  color?: (typeof ROLE_UI_COLORS)[number]
  uiPermissions?: string[]
} {
  if (typeof metadata !== 'string' || !metadata.trim()) return {}
  try {
    const parsed = JSON.parse(metadata) as { color?: string; uiPermissions?: unknown }
    const out: { color?: (typeof ROLE_UI_COLORS)[number]; uiPermissions?: string[] } = {}
    if (
      parsed.color &&
      (ROLE_UI_COLORS as readonly string[]).includes(parsed.color)
    ) {
      out.color = parsed.color as (typeof ROLE_UI_COLORS)[number]
    }
    if (Array.isArray(parsed.uiPermissions)) {
      out.uiPermissions = parsed.uiPermissions.map((entry) => String(entry))
    }
    return out
  } catch {
    // ignore malformed metadata
  }
  return {}
}

export type SettingsPolicyRule = {
  id: string
  subject: string
  resource: string
  action: string
  effect: 'allow' | 'deny'
}

export type SettingsRoleRecord = {
  id: string
  name: string
  description: string
  isSystem: boolean
  color: (typeof ROLE_UI_COLORS)[number]
  permissions: SettingsPolicyRule[]
  rawPermissions?: string[]
  isActive?: boolean
  createdAt: string
  updatedAt: string
}

export type SettingsUserRoleAssignment = {
  expiresAtMs?: number
  assignmentId: string
  roleId: string
}

export type SettingsUserRecord = {
  companyId?: string
  id: string
  userOrgId: string | null
  primaryRoleId: string
  accessRevision?: string
  name: string
  email: string
  department?: string
  status: 'active' | 'inactive' | 'pending'
  roles: string[]
  roleAssignments: SettingsUserRoleAssignment[]
  createdAt: string
  updatedAt: string
}

export function parsePermissionString(
  perm: string,
  roleId: string,
  index: number,
): SettingsPolicyRule {
  if (perm === '*:*') {
    return {
      id: `perm-${roleId}-${index}`,
      subject: roleId,
      resource: '*',
      action: '*',
      effect: 'allow',
    }
  }
  const lastColon = perm.lastIndexOf(':')
  if (lastColon === -1) {
    return {
      id: `perm-${roleId}-${index}`,
      subject: roleId,
      resource: perm,
      action: 'read',
      effect: 'allow',
    }
  }
  return {
    id: `perm-${roleId}-${index}`,
    subject: roleId,
    resource: perm.slice(0, lastColon),
    action: perm.slice(lastColon + 1),
    effect: 'allow',
  }
}

export function permissionsMapToStrings(
  selectedPermissions: Map<string, Set<string>>,
): string[] {
  const out = new Set<string>()
  selectedPermissions.forEach((actions, resource) => {
    actions.forEach((action) => {
      out.add(`${resource}:${action}`)
      for (const equivalent of backendPermissionEquivalents(resource, action)) {
        out.add(equivalent)
      }
    })
  })
  return [...out]
}

function backendPermissionEquivalents(resource: string, action: string): string[] {
  const writeAction = action === 'update' ? 'write' : action

  if (resource === 'admin:roles') {
    if (action === 'manage') return ['role:*']
    return [`role:${writeAction}`]
  }

  if (resource === 'admin:users') {
    if (action === 'create') return ['user_organization:create', 'user_role_assignment:create']
    if (action === 'delete') return ['user_organization:delete', 'user_role_assignment:delete']
    if (action === 'manage') return ['user_organization:*', 'user_role_assignment:*']
    return [`user_organization:${writeAction}`]
  }

  if (resource === 'admin:permissions') {
    if (action === 'manage') return ['org_permission:*', 'field_permission:*']
    return [`org_permission:${writeAction}`, `field_permission:${writeAction}`]
  }

  if (resource === 'admin:audit-log') {
    return [`audit_log:${writeAction}`]
  }

  if (resource === 'admin:organization') {
    if (action === 'manage') return ['organization:*', 'organization_settings:*']
    return [`organization:${writeAction}`, `organization_settings:${writeAction}`]
  }

  return []
}

export function mapApiRoleRow(row: Record<string, unknown>): SettingsRoleRecord {
  const id = scalarIdString(pickField(row, 'id'))
  const metadata = parseRoleMetadata(pickField(row, 'metadata'))
  const permissionsRaw = pickField<unknown>(row, 'permissions')
  const permissionStrings = Array.isArray(permissionsRaw)
    ? permissionsRaw.map((entry) => String(entry))
    : []
  return {
    id,
    name: String(pickField(row, 'name') ?? ''),
    description: String(pickField(row, 'description') ?? ''),
    isSystem: Boolean(pickField(row, 'isSystem', 'is_system') ?? false),
    color: metadata.color ?? defaultRoleColor(id),
    isActive: pickField(row, 'isActive', 'is_active') !== false,
    rawPermissions: Array.isArray(permissionsRaw) && permissionsRaw.every(p => typeof p === "string")
      ? permissionStrings : undefined,
    permissions: permissionStrings.map((perm, index) =>
      parsePermissionString(perm, id, index),
    ),
    createdAt: isoTimestamp(pickField(row, 'createdAt', 'created_at')),
    updatedAt: isoTimestamp(pickField(row, 'updatedAt', 'updated_at')),
  }
}

function mapUserStatus(
  profile: Record<string, unknown>,
  membership?: Record<string, unknown>,
): SettingsUserRecord['status'] {
  const profileActive = pickField<boolean>(profile, 'isActive', 'is_active')
  const membershipActive = membership
    ? pickField<boolean>(membership, 'isActive', 'is_active')
    : undefined
  if (profileActive === false || membershipActive === false) return 'inactive'
  const emailVerified = pickField<boolean>(profile, 'emailVerified', 'email_verified')
  if (emailVerified === false) return 'pending'
  return 'active'
}

export function mapSettingsUsers(
  profiles: QueryRows,
  memberships: QueryRows,
  assignments: QueryRows,
): SettingsUserRecord[] {
  const membershipByIdentity = new Map<string, Record<string, unknown>>()
  for (const row of memberships) {
    const identity = normalizeIdentityHex(pickField(row, 'userIdentity', 'user_identity'))
    if (identity) membershipByIdentity.set(identity, row)
  }

  const assignmentsByIdentity = new Map<string, SettingsUserRoleAssignment[]>()
  for (const row of assignments) {
    const identity = normalizeIdentityHex(pickField(row, 'userIdentity', 'user_identity'))
    if (!identity) continue
    if (!roleAssignmentIsCurrent(row)) continue
    const assignmentId = scalarIdString(pickField(row, 'id'))
    const roleId = scalarIdString(pickField(row, 'roleId', 'role_id'))
    if (!assignmentId || !roleId) continue
    const existing = assignmentsByIdentity.get(identity) ?? []
    const expires = roleAssignmentExpiryMicros(row)
    existing.push({ assignmentId, roleId, ...(expires == null ? {} : { expiresAtMs: Number(expires / 1000n) }) })
    assignmentsByIdentity.set(identity, existing)
  }

  return profiles.flatMap((profile) => {
    const identity = normalizeIdentityHex(pickField(profile, 'identity'))
    if (!identity) return []
    const membership = membershipByIdentity.get(identity)
    const roleAssignments = assignmentsByIdentity.get(identity) ?? []
    const primaryRoleId = membership ? scalarIdString(pickField(membership, 'roleId', 'role_id')) : ''
    const roles = [...new Set([primaryRoleId, ...roleAssignments.map((entry) => entry.roleId)].filter(Boolean))]
    const department = membership
      ? String(pickField(membership, 'jobTitle', 'job_title') ?? '').trim() || undefined
      : undefined
    const userOrgIdRaw = membership ? pickField(membership, 'id') : undefined
    const company = membership && pickField(membership, 'companyId', 'company_id')
    const record: SettingsUserRecord = {
      ...(company == null ? {} : { companyId: scalarIdString(company) }),
      id: identity,
      userOrgId: userOrgIdRaw != null ? scalarIdString(userOrgIdRaw) : null,
      primaryRoleId,
      accessRevision: pickField(profile, 'accessRevision', 'access_revision') == null ? undefined
        : scalarIdString(pickField(profile, 'accessRevision', 'access_revision')),
      name: String(pickField(profile, 'name') ?? ''),
      email: String(pickField(profile, 'email') ?? ''),
      department,
      status: mapUserStatus(profile, membership),
      roles,
      roleAssignments,
      createdAt: isoTimestamp(pickField(profile, 'createdAt', 'created_at')),
      updatedAt: isoTimestamp(pickField(profile, 'updatedAt', 'updated_at')),
    }
    return [record]
  })
}

export function useSettingsRoles(organizationId: bigint) {
  return useQuery<SettingsRoleRecord[]>({
    queryKey: ['settings-roles', rqBigIntKey(organizationId)],
    queryFn: async () => {
      const rows = await collectSettingsRows(
        (offset, limit) =>
          fetchSettingsList(
            `/api/settings/roles?limit=${limit}&offset=${offset}`,
            'Failed to fetch settings roles',
          ),
      )
      return rows.map(mapApiRoleRow)
    },
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

export function useUserRoleAssignments(organizationId: bigint) {
  return useQuery<UserRoleAssignment[]>({
    queryKey: ['user-role-assignments', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/user-role-assignment',
        'Failed to fetch user role assignments',
      ),
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

export function useUserOrganizations(organizationId: bigint) {
  return useQuery<UserOrganization[]>({
    queryKey: ['user-organizations', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/user-organization', 'Failed to fetch user organizations'),
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

type SettingsMembershipProjection = {
  id?: unknown
  userIdentity?: unknown
  user_identity?: unknown
  roleId?: unknown
  role_id?: unknown
  isActive?: unknown
  is_active?: unknown
  jobTitle?: unknown
  job_title?: unknown
}

export function useSettingsUsers(organizationId: bigint, search?: string) {
  const searchTerm = search?.trim() ?? ''
  return useQuery<SettingsUserRecord[]>({
    queryKey: ['settings-users', rqBigIntKey(organizationId), searchTerm],
    queryFn: async () => {
      const searchQuery = searchTerm
        ? `&search=${encodeURIComponent(searchTerm)}`
        : ''
      const profiles = await collectSettingsRows((offset, limit) => fetchSettingsList(
        `/api/settings/users?limit=${limit}&offset=${offset}${searchQuery}`, 'Failed to fetch settings users',
      ))
      const memberships = profiles.flatMap(row => row.membership && typeof row.membership === 'object' ? [row.membership as SettingsMembershipProjection] : [])
      const assignments = profiles.flatMap(row => Array.isArray(row.roleAssignments) ? row.roleAssignments as QueryRows : [])
      return mapSettingsUsers(profiles, memberships, assignments)
    },
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

// ── Mutations — Roles ─────────────────────────────────────────────────────────

export function useCreateRole(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (formData) => {
      const params = {
        name: String(formData.name ?? ''),
        description: formData.description ? String(formData.description) : null,
        parentId: formData.parentId ?? null,
        permissions: Array.isArray(formData.permissions)
          ? formData.permissions.map((entry) => String(entry))
          : [],
        isActive: formData.isActive !== false,
        metadata:
          formData.metadata != null && String(formData.metadata).trim() !== ''
            ? String(formData.metadata)
            : null,
      }
      const { urlPath, init } = stdbBffCommandPost("create_role", { params: stdbParamsToJson(params, "CreateRoleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create role')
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
    { roleId: string | number | bigint; params: Record<string, unknown> }
  >({
    mutationFn: async ({ roleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_role", { roleId: toScalarU64(roleId), params: stdbParamsToJson(params, "UpdateRoleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw await authResponseError(r, 'Failed to update role')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

async function authResponseError(response: Response, fallback: string): Promise<Error> {
  const result = await response.json().catch(() => null) as { error?: string | { message?: string } } | null
  return new Error(typeof result?.error === 'string' ? result.error : result?.error?.message ?? fallback)
}

export function useSetMemberAccess(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, {
    user: SettingsUserRecord; primaryRoleId: string; roleIds: string[]; isActive: boolean; jobTitle?: string
  }>({
    mutationFn: async ({ user, primaryRoleId, roleIds, isActive, jobTitle }) => {
      if (user.accessRevision == null) throw new Error('Reload users before changing member access')
      await dispatchNamedOperation('set_member_access', {
        userIdentity: encodeIdentity(user.id),
        params: stdbParamsToJson({
          primary_role_id: toScalarU64(primaryRoleId),
          additional_role_ids: roleIds.filter(id => id !== primaryRoleId).map(toScalarU64),
          expected_primary_role_id: toScalarU64(user.primaryRoleId),
          expected_role_ids: user.roles.map(toScalarU64),
          expected_access_revision: toScalarU64(user.accessRevision),
          expected_is_active: user.status === 'active', is_active: isActive,
          job_title: jobTitle ?? null,
        }, 'SetMemberAccessParams'),
      }, 'Failed to update member access')
    },
    onSuccess: () => invalidateAuthModule(qc, organizationId),
  })
}

export type AssignRoleParamsInput = {
  expiresAtMicros: bigint | number | string | null
  metadata: string | null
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
      const { urlPath, init } = stdbBffCommandPost("assign_role", { userIdentity: encodeIdentity(userIdentity), roleId: role, params: stdbParamsToJson({
          expiresAtMicros:
            params.expiresAtMicros != null && String(params.expiresAtMicros).trim() !== ''
              ? toScalarU64(params.expiresAtMicros as ScalarId)
              : null,
          metadata: params.metadata,
        }) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to assign role')
      const rows = await fetchQueryList('/api/query/user-role-assignment', 'Failed to read role assignment')
      const effect = resolveActiveRoleAssignmentEffect(rows, organizationId, userIdentity, role)
      if (!effect) throw new Error('Role assignment did not read back as active')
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
      if (!r.ok) throw new Error('Failed to revoke role')
      const rows = await fetchQueryList('/api/query/user-role-assignment', 'Failed to read role assignment')
      const effect = resolveRevokedRoleAssignmentEffect(rows, organizationId, id)
      if (!effect) throw new Error('Role assignment did not read back as revoked')
      return effect
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

// ── Mutations — Audit ─────────────────────────────────────────────────────────

export function useCreateAuditRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (formData) => {
      const params = toCreateAuditRuleParams(formData)
      const { urlPath, init } = stdbBffCommandPost("create_audit_rule", { params: stdbParamsToJson(params, "CreateAuditRuleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create audit rule')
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
    { ruleId: string | number | bigint; params: Record<string, unknown> }
  >({
    mutationFn: async ({ ruleId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_audit_rule", { ruleId: toScalarU64(ruleId), params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update audit rule')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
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

export function useLogAuditEvent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, LogAuditEventInput>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("log_audit_event", { params: stdbParamsToJson({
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
        }) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to log audit event')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

// ── Mutations — User Management ───────────────────────────────────────────────

export function useCreateUserInvite(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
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
      if (!r.ok) throw new Error('Failed to create user invite')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateUserProfile(_organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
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
      if (!r.ok) throw new Error('Failed to update user profile')
    },
    onSuccess: async () => {
      // Display preferences do not change roles, permissions or admission.
      // Refresh the account profile without fanning out authority requests.
      await qc.invalidateQueries({ queryKey: ['current-user-profile'] })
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
      if (!r.ok) throw new Error('Failed to update org member role')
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
      if (!r.ok) throw new Error('Failed to update user organization status')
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
      if (!r.ok) throw new Error('Failed to remove user from organization')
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
      params: Record<string, unknown>
    }
  >({
    mutationFn: async ({ userOrgId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_org_member_details", { userOrgId: toScalarU64(userOrgId), params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update org member details')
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
      if (!r.ok) throw new Error('Failed to update user email')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

// ── Mutations — User Sessions ────────────────────────────────────────────────

export function useCreateUserSession(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (sessionParams) => {
      const { urlPath, init } = stdbBffCommandPost("create_user_session", { params: stdbParamsToJson(sessionParams) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create user session')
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
      if (!r.ok) throw new Error('Failed to end user session')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

// ── Mutations — Privacy & Credentials ────────────────────────────────────────

export type RecordPrivacyConsentInput = {
  contactId: ScalarId
  consentType: string
  granted: boolean
  ipAddress: string | null
  userAgent: string | null
  metadata: string | null
}

export function useRecordPrivacyConsent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, RecordPrivacyConsentInput>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("record_privacy_consent", { params: stdbParamsToJson({
          contactId: toScalarU64(params.contactId),
          consentType: params.consentType,
          granted: params.granted,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          metadata: params.metadata,
        }) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to record privacy consent')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
      await invalidateResourceQueries(qc, organizationId, ["privacy-consent"])
    },
  })
}

export function useUpdateGoogleDriveCredentials(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      userId: string | number | bigint
      credentials: Record<string, unknown>
    }
  >({
    mutationFn: async ({ userId, credentials }) => {
      const { urlPath, init } = stdbBffCommandPost("update_google_drive_credentials", {
        connectionId: toScalarU64(userId),
        credentialsReference: JSON.stringify(credentials),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update Google Drive credentials')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

export function useUpdateWhatsappCredentials(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    void,
    Error,
    {
      userId: string | number | bigint
      credentials: Record<string, unknown>
    }
  >({
    mutationFn: async ({ userId, credentials }) => {
      const { urlPath, init } = stdbBffCommandPost("update_whatsapp_credentials", { accountId: userId, params: stdbParamsToJson(credentials) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update WhatsApp credentials')
    },
    onSuccess: async () => {
      await invalidateAuthModule(qc, organizationId)
    },
  })
}

// ── Mutations — Field permissions & org membership (admin platform) ──────────

function optionalStringField(value: unknown): string | null {
  const raw = String(value ?? "").trim()
  return raw ? raw : null
}

function identityForReducer(value: string): string {
  return identityHexForAssign(value)
}

function timestampFromDatetime(value: unknown): { microsSinceUnixEpoch: bigint } {
  const raw = String(value ?? "").trim()
  if (!raw) throw new Error("expiresAt is required")
  const millis = Date.parse(raw)
  if (!Number.isFinite(millis)) throw new Error("expiresAt must be a valid date/time")
  return { microsSinceUnixEpoch: BigInt(millis) * 1000n }
}

export type GrantFieldPermissionInput = {
  roleId: string | number | bigint
  resource: string
  action?: "Read" | "Write"
  allowedFields: string[]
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

export function useSodConflictRules(organizationId: bigint) {
  return useQuery<SodConflictRule[]>({
    queryKey: ["sod-conflict-rules", rqBigIntKey(organizationId)],
    queryFn: async () => {
      const list = (await stdbBrowserQuery("sod-conflict-rules")) as SodConflictRule[]
      return Array.isArray(list) ? list : []
    },
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

export function useCreateSodConflictRule(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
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
  return useMutation<void, Error, { ruleId: bigint | number | string; params: Record<string, unknown> }>({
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
          user_identity: identityForReducer(userIdentity),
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

export function useDelegatedAdminScopes(organizationId: bigint) {
  return useQuery<DelegatedAdminScope[]>({
    queryKey: ["delegated-admin-scopes", rqBigIntKey(organizationId)],
    queryFn: async () => {
      const list = (await stdbBrowserQuery("delegated-admin-scopes")) as DelegatedAdminScope[]
      return Array.isArray(list) ? list : []
    },
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

function memberSetupMetadata(temporary: boolean, companyId: string, metadata: string | null): string | null {
  if (!temporary) return metadata
  if (!companyId.trim() || BigInt(companyId) <= 0n) throw new Error("Select a company for temporary setup access")
  if (metadata) throw new Error("Temporary setup access cannot replace other metadata")
  return "lumiere-platform-bootstrap-request-v1"
}

export function useAddOrgMember(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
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
        userIdentity: encodeIdentity(identityForReducer(String(formData.userIdentity ?? ""))),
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
  return useMutation<void, Error, Record<string, unknown>>({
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
        userIdentity: encodeIdentity(identityForReducer(String(formData.userIdentity ?? ""))),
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
        invitedBy: identityForReducer(invitedBy),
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

// ── Types (re-exported so client components import from one place) ─────────────
export type {
  CreateRoleParams,
  UpdateRoleParams,
  CreateAuditRuleParams,
} from '@lumiere/stdb/types'
export type { CreateUserInviteParams } from '@lumiere/stdb/types'
