"use client"

import type { useQueryClient } from "@tanstack/react-query"
import { apiFetch, fetchQueryList, rqBigIntKey, type QueryRow, type QueryRows } from "../../http"
import { roleAssignmentExpiryMicros, roleAssignmentIsCurrent } from "../auth-role-assignment"

/** Signed-in user's canonical profile (platform-control), for shell display. */
export interface CurrentUserProfile {
  email: string
  name: string
  firstName: string | null
  lastName: string | null
  timezone?: string
  language?: string
}

export const ROLE_UI_COLORS = ["blue", "green", "orange", "red", "purple", "teal"] as const

export type SettingsPolicyRule = {
  id: string
  subject: string
  resource: string
  action: string
  effect: "allow" | "deny"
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
  status: "active" | "inactive" | "pending"
  roles: string[]
  roleAssignments: SettingsUserRoleAssignment[]
  createdAt: string
  updatedAt: string
}

export function invalidateSettingsQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  const org = rqBigIntKey(organizationId)
  return [
    qc.invalidateQueries({ queryKey: ["settings-roles", org] }),
    qc.invalidateQueries({ queryKey: ["settings-users", org] }),
    qc.invalidateQueries({ queryKey: ["users", org] }),
    qc.invalidateQueries({ queryKey: ["user-role-assignments", org] }),
    qc.invalidateQueries({ queryKey: ["user-organizations", org] }),
    qc.invalidateQueries({ queryKey: ["auth-access"] }),
    qc.invalidateQueries({
      queryKey: ["api-gateway", org, "GET", "/v1/settings/roles"],
    }),
    qc.invalidateQueries({
      queryKey: ["api-gateway", org, "GET", "/v1/settings/users"],
    }),
  ]
}

export function invalidateAuthModule(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  const org = rqBigIntKey(organizationId)
  return Promise.all([
    qc.invalidateQueries({ queryKey: ["audit-log", org] }),
    qc.invalidateQueries({ queryKey: ["audit-rules", org] }),
    qc.invalidateQueries({ queryKey: ["user-sessions", org] }),
    qc.invalidateQueries({ queryKey: ["user-invites", org] }),
    qc.invalidateQueries({ queryKey: ["current-user-profile"] }),
    ...invalidateSettingsQueries(qc, organizationId),
  ])
}

export async function fetchSettingsList(path: string, errorMessage: string): Promise<QueryRows> {
  const r = await apiFetch(path)
  if (!r.ok) throw new Error(errorMessage)
  const json = (await r.json()) as unknown
  if (!json || typeof json !== "object" || !("data" in json)) return []
  const raw = (json as { data: unknown }).data
  if (!Array.isArray(raw)) return []
  return raw.filter((row): row is QueryRows[number] => !!row && typeof row === "object")
}

export async function collectSettingsRows(
  fetchPage: (offset: number, limit: number) => Promise<QueryRows>,
  pageSize = 100,
): Promise<QueryRows> {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) {
    throw new Error("pageSize must be a positive safe integer")
  }

  const rows: QueryRows = []
  for (let offset = 0; ; offset += pageSize) {
    const page = await fetchPage(offset, pageSize)
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

export function fetchOrganizationUserProfiles(searchTerm = ""): Promise<QueryRows> {
  const searchQuery = searchTerm ? `&search=${encodeURIComponent(searchTerm)}` : ""
  return collectSettingsRows((offset, limit) =>
    fetchQueryList(
      `/api/settings/users?limit=${limit}&offset=${offset}${searchQuery}`,
      "Failed to fetch organization users",
    ),
  )
}

export function pickField<T>(row: QueryRow, ...keys: string[]): T | undefined {
  for (const key of keys) {
    const value = row[key]
    if (value !== undefined && value !== null) return value as T
  }
  return undefined
}

export function normalizeIdentityHex(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return ""
    return trimmed.replace(/^0x/i, "").toLowerCase()
  }
  if (value && typeof value === "object") {
    const hex = pickField<unknown>(value as QueryRow, "hex", "Hex")
    if (hex != null) return normalizeIdentityHex(hex)
  }
  return String(value ?? "").trim().replace(/^0x/i, "").toLowerCase()
}

export function identityHexForAssign(value: string): string {
  const normalized = normalizeIdentityHex(value)
  return normalized ? `0x${normalized}` : value.trim()
}

export function optionalStringField(value: unknown): string | null {
  const raw = String(value ?? "").trim()
  return raw ? raw : null
}

export function timestampFromDatetime(value: unknown): { microsSinceUnixEpoch: bigint } {
  const raw = String(value ?? "").trim()
  if (!raw) throw new Error("expiresAt is required")
  const millis = Date.parse(raw)
  if (!Number.isFinite(millis)) throw new Error("expiresAt must be a valid date/time")
  return { microsSinceUnixEpoch: BigInt(millis) * 1000n }
}

export async function authResponseError(response: Response, fallback: string): Promise<Error> {
  const result = await response.json().catch(() => null) as { error?: string | { message?: string } } | null
  return new Error(typeof result?.error === "string" ? result.error : result?.error?.message ?? fallback)
}

function scalarIdString(value: unknown): string {
  if (value == null) return ""
  return String(value)
}

function isoTimestamp(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
    return new Date(ms).toISOString()
  }
  if (value && typeof value === "object") {
    const micros = pickField<number>(
      value as QueryRow,
      "microsSinceUnixEpoch",
      "micros_since_unix_epoch",
    )
    if (typeof micros === "number" && Number.isFinite(micros)) {
      return new Date(Math.floor(micros / 1000)).toISOString()
    }
  }
  return new Date().toISOString()
}

function defaultRoleColor(id: string): (typeof ROLE_UI_COLORS)[number] {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash + id.charCodeAt(i)) % ROLE_UI_COLORS.length
  }
  return ROLE_UI_COLORS[hash] ?? "blue"
}

function parseRoleMetadata(metadata: unknown): {
  color?: (typeof ROLE_UI_COLORS)[number]
  uiPermissions?: string[]
} {
  if (typeof metadata !== "string" || !metadata.trim()) return {}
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

export function parsePermissionString(
  perm: string,
  roleId: string,
  index: number,
): SettingsPolicyRule {
  if (perm === "*:*") {
    return {
      id: `perm-${roleId}-${index}`,
      subject: roleId,
      resource: "*",
      action: "*",
      effect: "allow",
    }
  }
  const lastColon = perm.lastIndexOf(":")
  if (lastColon === -1) {
    return {
      id: `perm-${roleId}-${index}`,
      subject: roleId,
      resource: perm,
      action: "read",
      effect: "allow",
    }
  }
  return {
    id: `perm-${roleId}-${index}`,
    subject: roleId,
    resource: perm.slice(0, lastColon),
    action: perm.slice(lastColon + 1),
    effect: "allow",
  }
}

function backendPermissionEquivalents(resource: string, action: string): string[] {
  const writeAction = action === "update" ? "write" : action

  if (resource === "admin:roles") {
    if (action === "manage") return ["role:*"]
    return [`role:${writeAction}`]
  }

  if (resource === "admin:users") {
    if (action === "create") return ["user_organization:create", "user_role_assignment:create"]
    if (action === "delete") return ["user_organization:delete", "user_role_assignment:delete"]
    if (action === "manage") return ["user_organization:*", "user_role_assignment:*"]
    return [`user_organization:${writeAction}`]
  }

  if (resource === "admin:permissions") {
    if (action === "manage") return ["org_permission:*", "field_permission:*"]
    return [`org_permission:${writeAction}`, `field_permission:${writeAction}`]
  }

  if (resource === "admin:audit-log") {
    if (action === "manage") return ["audit_log:*", "audit_rule:*"]
    return [`audit_log:${writeAction}`]
  }

  if (resource === "admin:organization") {
    if (action === "manage") return ["organization:*", "organization_settings:*"]
    return [`organization:${writeAction}`, `organization_settings:${writeAction}`]
  }

  return []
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

export function mapApiRoleRow(row: QueryRow): SettingsRoleRecord {
  const id = scalarIdString(pickField(row, "id"))
  const metadata = parseRoleMetadata(pickField(row, "metadata"))
  const permissionsRaw = pickField<unknown>(row, "permissions")
  const permissionStrings = Array.isArray(permissionsRaw)
    ? permissionsRaw.map((entry) => String(entry))
    : []
  return {
    id,
    name: String(pickField(row, "name") ?? ""),
    description: String(pickField(row, "description") ?? ""),
    isSystem: Boolean(pickField(row, "isSystem", "is_system") ?? false),
    color: metadata.color ?? defaultRoleColor(id),
    isActive: pickField(row, "isActive", "is_active") !== false,
    rawPermissions: Array.isArray(permissionsRaw) && permissionsRaw.every(p => typeof p === "string")
      ? permissionStrings : undefined,
    permissions: permissionStrings.map((perm, index) =>
      parsePermissionString(perm, id, index),
    ),
    createdAt: isoTimestamp(pickField(row, "createdAt", "created_at")),
    updatedAt: isoTimestamp(pickField(row, "updatedAt", "updated_at")),
  }
}

function mapUserStatus(
  profile: QueryRow,
  membership?: QueryRow,
): SettingsUserRecord["status"] {
  const profileActive = pickField<boolean>(profile, "isActive", "is_active")
  const membershipActive = membership
    ? pickField<boolean>(membership, "isActive", "is_active")
    : undefined
  if (profileActive === false || membershipActive === false) return "inactive"
  const emailVerified = pickField<boolean>(profile, "emailVerified", "email_verified")
  if (emailVerified === false) return "pending"
  return "active"
}

export function mapSettingsUsers(
  profiles: QueryRows,
  memberships: QueryRows,
  assignments: QueryRows,
): SettingsUserRecord[] {
  const membershipByIdentity = new Map<string, QueryRow>()
  for (const row of memberships) {
    const identity = normalizeIdentityHex(pickField(row, "userIdentity", "user_identity"))
    if (identity) membershipByIdentity.set(identity, row)
  }

  const assignmentsByIdentity = new Map<string, SettingsUserRoleAssignment[]>()
  for (const row of assignments) {
    const identity = normalizeIdentityHex(pickField(row, "userIdentity", "user_identity"))
    if (!identity) continue
    if (!roleAssignmentIsCurrent(row)) continue
    const assignmentId = scalarIdString(pickField(row, "id"))
    const roleId = scalarIdString(pickField(row, "roleId", "role_id"))
    if (!assignmentId || !roleId) continue
    const existing = assignmentsByIdentity.get(identity) ?? []
    const expires = roleAssignmentExpiryMicros(row)
    existing.push({ assignmentId, roleId, ...(expires == null ? {} : { expiresAtMs: Number(expires / 1000n) }) })
    assignmentsByIdentity.set(identity, existing)
  }

  return profiles.flatMap((profile) => {
    const identity = normalizeIdentityHex(pickField(profile, "identity"))
    if (!identity) return []
    const membership = membershipByIdentity.get(identity)
    const roleAssignments = assignmentsByIdentity.get(identity) ?? []
    const primaryRoleId = membership ? scalarIdString(pickField(membership, "roleId", "role_id")) : ""
    const roles = [...new Set([primaryRoleId, ...roleAssignments.map((entry) => entry.roleId)].filter(Boolean))]
    const department = membership
      ? String(pickField(membership, "jobTitle", "job_title") ?? "").trim() || undefined
      : undefined
    const userOrgIdRaw = membership ? pickField(membership, "id") : undefined
    const company = membership && pickField(membership, "companyId", "company_id")
    const record: SettingsUserRecord = {
      ...(company == null ? {} : { companyId: scalarIdString(company) }),
      id: identity,
      userOrgId: userOrgIdRaw != null ? scalarIdString(userOrgIdRaw) : null,
      primaryRoleId,
      accessRevision: pickField(profile, "accessRevision", "access_revision") == null ? undefined
        : scalarIdString(pickField(profile, "accessRevision", "access_revision")),
      name: String(pickField(profile, "name") ?? ""),
      email: String(pickField(profile, "email") ?? ""),
      department,
      status: mapUserStatus(profile, membership),
      roles,
      roleAssignments,
      createdAt: isoTimestamp(pickField(profile, "createdAt", "created_at")),
      updatedAt: isoTimestamp(pickField(profile, "updatedAt", "updated_at")),
    }
    return [record]
  })
}
