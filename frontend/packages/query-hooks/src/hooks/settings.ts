"use client"



import { stdbBffCommandPost } from "@lumiere/stdb/commands";
import { apiFetch, rqBigIntKey } from "../http"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
/**
 * Settings hooks — Organization and system configuration
 *
 * Wraps REST API calls with React Query for the Settings module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from '@lumiere/erp-session'
import { currenciesQueryOptions } from './settings-currencies'

// ── Organization Queries & Mutations ───────────────────────────────────────

export interface OrganizationRecord {
  id?: bigint | number | string
  organizationId?: bigint | number | string
  name?: string
  code?: string
  description?: string | null
  logoUrl?: string | null
  website?: string | null
  email?: string | null
  phone?: string | null
  currencyId?: bigint | number | string | null
  timezone?: string | null
  dateFormat?: string | null
  language?: string | null
  isActive?: boolean
  [key: string]: unknown
}

interface OrganizationPayloadEnvelope extends OrganizationRecord {
  data?: unknown
}

function unwrapOrganizationRow(payload: unknown): OrganizationRecord | null {
  if (!payload || typeof payload !== "object") return null
  if (Array.isArray(payload)) {
    const first = payload[0]
    return first && typeof first === "object" && !Array.isArray(first)
      ? (first as OrganizationRecord)
      : null
  }
  const obj = payload as OrganizationPayloadEnvelope
  if ("data" in obj) {
    const inner = obj.data
    if (Array.isArray(inner)) {
      const first = inner[0]
      return first && typeof first === "object" && !Array.isArray(first)
        ? (first as OrganizationRecord)
        : null
    }
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      return inner as OrganizationRecord
    }
    return null
  }
  return obj as OrganizationRecord
}

export function useOrganization(
  organizationId: bigint,
  options?: { enabled?: boolean },
) {
  return useQuery<OrganizationRecord | null>({
    queryKey: ["organization", rqBigIntKey(organizationId)],
    enabled: (options?.enabled ?? true) && organizationId > 0n,
    staleTime: 120_000,
    queryFn: async () => {
      const response = await apiFetch("/api/query/organization")
      if (!response.ok) {
        throw Object.assign(new Error("Failed to fetch organization"), { status: response.status })
      }
      const json: unknown = await response.json()
      return unwrapOrganizationRow(json)
    },
  })
}

export function useUpsertOrganizationSettings(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (settings) => {
      const { urlPath, init } = stdbBffCommandPost("upsert_organization_settings", { params: stdbParamsToJson(settings as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to save organization settings')
    },
    onSuccess: () => {
      // Invalidate any queries that might depend on organization settings
      qc.invalidateQueries({ queryKey: ['organization-settings', rqBigIntKey(organizationId)] })
    },
  })
}

export function useUpdateOrganization(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("update_organization", { params: stdbParamsToJson(params as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update organization')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['organization', rqBigIntKey(organizationId)] })
    },
  })
}

export function useCreateOrganization() {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_organization", { params: stdbParamsToJson(params as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create organization')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['organizations'] })
    },
  })
}

// ── Reference data (superuser) ───────────────────────────────────────────────

/** Active tenant currencies, or the authenticated code-only onboarding catalog before tenant creation. */
export function useCurrencies() {
  const session = useErpSession()
  return useQuery<Record<string, unknown>[]>(currenciesQueryOptions(session))
}

export function useCreateCountry() {
  const qc = useQueryClient()
  return useMutation<void, Error, { code: string; params: Record<string, unknown> }>({
    mutationFn: async ({ code, params }) => {
      const { urlPath, init } = stdbBffCommandPost('create_country', {
        code: code.trim(),
        params: stdbParamsToJson(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create country')
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['countries'] })
    },
  })
}

export function useCreateCurrency() {
  const qc = useQueryClient()
  return useMutation<void, Error, { code: string; params: Record<string, unknown> }>({
    mutationFn: async ({ code, params }) => {
      const { urlPath, init } = stdbBffCommandPost('create_currency', {
        code: code.trim(),
        params: stdbParamsToJson(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create currency')
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['currencies'] })
    },
  })
}
