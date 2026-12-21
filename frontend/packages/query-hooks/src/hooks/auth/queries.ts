"use client"

import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { stdbBrowserQuery } from "@lumiere/stdb/browser-http"
import type {
  AuditLog,
  AuditRule,
  DelegatedAdminScope,
  SodConflictRule,
  UserOrganization,
  UserRoleAssignment,
} from "@lumiere/stdb/types"
import { apiFetch, fetchQueryList, rqBigIntKey, type QueryRows } from "../../http"
import {
  collectSettingsRows,
  fetchOrganizationUserProfiles,
  fetchSettingsList,
  mapApiRoleRow,
  mapSettingsUsers,
  type CurrentUserProfile,
  type SettingsRoleRecord,
  type SettingsUserRecord,
} from "./shared"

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

export function useAuditLog(organizationId: bigint, initialData?: AuditLog[]) {
  return useQuery<AuditLog[]>({
    queryKey: ["audit-log", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/audit-log", "Failed to fetch audit log"),
    enabled: organizationId > 0n,
    staleTime: 30_000,
    initialData,
  })
}

export function useAuditRules(organizationId: bigint, initialData?: AuditRule[]) {
  return useQuery<AuditRule[]>({
    queryKey: ["audit-rules", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/audit-rules", "Failed to fetch audit rules"),
    staleTime: 30_000,
    initialData,
  })
}

export function useCurrentUserProfile(enabled = true) {
  const { identity } = useErpSession()
  return useQuery<CurrentUserProfile>({
    queryKey: ["current-user-profile", identity],
    queryFn: async () => {
      const r = await apiFetch("/api/auth/profile")
      if (!r.ok) throw new Error("Failed to fetch user profile")
      const json = (await r.json()) as { data: CurrentUserProfile }
      return json.data
    },
    enabled,
    staleTime: 5 * 60_000,
  })
}

export function useUserSessions(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ["user-sessions", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/user-sessions", "Failed to fetch user sessions"),
    staleTime: 30_000,
    initialData,
  })
}

export function useUserInvites(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ["user-invites", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/user-invites", "Failed to fetch user invites"),
    staleTime: 30_000,
    initialData,
  })
}

export function useSettingsRoles(organizationId: bigint) {
  return useQuery<SettingsRoleRecord[]>({
    queryKey: ["settings-roles", rqBigIntKey(organizationId)],
    queryFn: async () => {
      const rows = await collectSettingsRows(
        (offset, limit) =>
          fetchSettingsList(
            `/api/settings/roles?limit=${limit}&offset=${offset}`,
            "Failed to fetch settings roles",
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
    queryKey: ["user-role-assignments", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        "/api/query/user-role-assignment",
        "Failed to fetch user role assignments",
      ),
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

export function useUserOrganizations(organizationId: bigint) {
  return useQuery<UserOrganization[]>({
    queryKey: ["user-organizations", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/user-organization", "Failed to fetch user organizations"),
    enabled: organizationId > 0n,
    staleTime: 30_000,
  })
}

export function useSettingsUsers(organizationId: bigint, search?: string) {
  const searchTerm = search?.trim() ?? ""
  return useQuery<SettingsUserRecord[]>({
    queryKey: ["settings-users", rqBigIntKey(organizationId), searchTerm],
    queryFn: async () => {
      const profiles = await fetchOrganizationUserProfiles(searchTerm)
      const memberships = profiles.flatMap((row) => row.membership && typeof row.membership === "object" ? [row.membership as SettingsMembershipProjection] : [])
      const assignments = profiles.flatMap((row) => Array.isArray(row.roleAssignments) ? row.roleAssignments as QueryRows : [])
      return mapSettingsUsers(profiles, memberships, assignments)
    },
    enabled: organizationId > 0n,
    staleTime: 30_000,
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
