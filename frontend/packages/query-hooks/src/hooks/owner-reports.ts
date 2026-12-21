"use client"

/**
 * Owner-report hooks for the typed report catalog and preview BFF.
 *
 * These call `/api/reports/*` endpoints backed by `api-server/src/reports`.
 * Organization scope is resolved server-side from the session; hooks only pass
 * the user-selected company, date, and timezone.
 */

import { useMutation, useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useEffect, useRef } from "react"

import type {
  DailyBusinessSummaryReportV1,
  ReportCatalogV1,
  GeneratedOwnerReportHistoryRow,
  OwnerReportScheduleList,
  ReportKey,
  ReportPreview,
  ReportPreviewRequest,
  MarginSupplyScenario,
} from "@lumiere/erp-shared/report-schemas"

import { httpResponseError } from "@lumiere/api-client/response-error"
import { apiFetch, rqBigIntKey } from "../http"

export type { ReportCatalogV1, ReportKey, ReportPreview, ReportPreviewRequest }
export type { GeneratedOwnerReportHistoryRow }
export type { OwnerReportScheduleList }
export type { DailyBusinessSummaryReportV1 }

export interface ReportPreviewInput {
  reportKey: ReportKey
  companyId: number
  date: string
  timezone: string
  scenario?: MarginSupplyScenario
}

const OWNER_REPORTS_QUERY_KEY = "owner-reports"

export function useReportCatalog(organizationId: bigint) {
  return useQuery<ReportCatalogV1>({
    queryKey: [OWNER_REPORTS_QUERY_KEY, "catalog", rqBigIntKey(organizationId)],
    queryFn: async () => {
      const response = await apiFetch("/api/reports/catalog")
      if (!response.ok) {
        throw await httpResponseError(response, "Failed to fetch report catalog")
      }
      return response.json() as Promise<ReportCatalogV1>
    },
    staleTime: 60_000,
  })
}

export function useReportPreview(organizationId: bigint) {
  return useMutation<ReportPreview, Error, ReportPreviewInput>({
    mutationKey: [OWNER_REPORTS_QUERY_KEY, "preview", rqBigIntKey(organizationId)],
    mutationFn: async (input) => {
      const body: ReportPreviewRequest = {
        companyId: input.companyId,
        date: input.date,
        timezone: input.timezone,
        scenario: input.scenario,
      }
      const response = await apiFetch(`/api/reports/${encodeURIComponent(input.reportKey)}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const text = await response.text().catch(() => "Preview request failed")
        throw new Error(text)
      }
      return response.json() as Promise<ReportPreview>
    },
  })
}

export function exactReportId(id: string | number | undefined): string | undefined {
  if (typeof id === "number") return Number.isSafeInteger(id) && id > 0 ? String(id) : undefined
  return id && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n ? id : undefined
}

async function generatedPdf(response: Response, onGenerated?: (id: string) => void): Promise<Blob> {
  const blob = await response.blob()
  const id = exactReportId(response.headers.get("X-Lumiere-Owner-Report-Id") ?? undefined)
  if (id) onGenerated?.(id)
  return blob
}

export function useReportPdf(onGenerated?: (id: string) => void) {
  return useMutation<Blob, Error, ReportPreviewInput>({
    mutationFn: async (input) => {
      const response = await apiFetch(`/api/reports/${encodeURIComponent(input.reportKey)}/pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId: input.companyId, date: input.date, timezone: input.timezone, scenario: input.scenario }),
      })
      if (!response.ok) throw new Error(await response.text())
      return generatedPdf(response, onGenerated)
    },
  })
}

export function useRerunOwnerReport(onGenerated?: (id: string) => void) {
  return useMutation<Blob, Error, string>({
    mutationFn: async (id) => {
      const response = await apiFetch(`/api/reports/history/${id}/rerun`, { method: "POST" })
      if (!response.ok) throw await httpResponseError(response, "Could not rerun this report")
      return generatedPdf(response, onGenerated)
    },
  })
}

export function useGeneratedOwnerReportHistory(organizationId: bigint, companyId?: number, preferredReportId?: string) {
  const session = useErpSession()
  const actor = session.connected && session.identity && session.identity !== "unknown" &&
    String(session.organizationId) === String(organizationId) && companyId && session.companyIds?.includes(companyId)
    ? session.identity : null
  // Private saves can fall outside the default history window. Request the
  // exact receipt only in this active scope, without pinning it to navigation.
  const scope = JSON.stringify([actor, companyId, rqBigIntKey(organizationId), preferredReportId])
  const selection = useRef<{ scope: string; id: string } | null>(null)
  useEffect(() => {
    if (selection.current?.scope !== scope) selection.current = null
  }, [scope])
  const history = useQuery<GeneratedOwnerReportHistoryRow[]>({
    queryKey: [OWNER_REPORTS_QUERY_KEY, "history", rqBigIntKey(organizationId), companyId ?? 0, preferredReportId ?? "", actor],
    enabled: actor !== null,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!actor) throw new Error("Report history requires an active company membership")
      const params = new URLSearchParams({ companyId: String(companyId) })
      const selected = selection.current?.scope === scope ? selection.current.id : preferredReportId
      if (selected) params.set("preferredReportId", selected)
      const response = await apiFetch(`/api/reports/history?${params}`, { signal, cache: "no-store" })
      if (!response.ok) throw new Error("Failed to fetch generated report history")
      return response.json() as Promise<GeneratedOwnerReportHistoryRow[]>
    },
  })
  return {
    ...history,
    refreshPrivate(id?: string) {
      const receipt = exactReportId(id)
      if (receipt) selection.current = { scope, id: receipt }
      void history.refetch()
    },
  }
}

type OwnerReportScheduleTiming = {
  frequency: "daily" | "weekly" | "monthly"
  hour: number
  minute: number
  timezone: string
}

export interface OwnerReportScheduleInput extends OwnerReportScheduleTiming {
  name: string
  companyId: number
  reportKey: ReportKey
  recipientIdentities: string[]
  isActive?: boolean
}

export function useOwnerReportSchedulePreview(organizationId: bigint, timing: OwnerReportScheduleTiming, enabled: boolean) {
  return useQuery<{ nextRun: string }>({
    queryKey: [OWNER_REPORTS_QUERY_KEY, "schedule-preview", rqBigIntKey(organizationId), timing],
    enabled,
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        frequency: timing.frequency,
        hour: String(timing.hour),
        minute: String(timing.minute),
        timezone: timing.timezone,
      })
      const response = await apiFetch(`/api/reports/schedules/preview?${params}`, { signal })
      if (!response.ok) throw new Error("Failed to preview the next delivery")
      return response.json() as Promise<{ nextRun: string }>
    },
  })
}

export function useOwnerReportSchedules(organizationId: bigint, companyId?: number) {
  return useQuery<OwnerReportScheduleList>({
    queryKey: [OWNER_REPORTS_QUERY_KEY, "schedules", rqBigIntKey(organizationId), companyId ?? 0],
    enabled: Boolean(companyId && companyId > 0),
    queryFn: async () => {
      const response = await apiFetch(`/api/reports/schedules?companyId=${companyId}`)
      if (!response.ok) throw new Error("Failed to fetch owner-report schedules")
      return response.json() as Promise<OwnerReportScheduleList>
    },
  })
}

export function useCreateOwnerReportSchedule(organizationId: bigint) {
  return useMutation<void, Error, OwnerReportScheduleInput>({
    mutationKey: [OWNER_REPORTS_QUERY_KEY, "schedule-create", rqBigIntKey(organizationId)],
    mutationFn: async (input) => {
      const response = await apiFetch("/api/reports/schedules", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      })
      if (!response.ok) throw new Error(await response.text())
    },
  })
}

export function useRunOwnerReportSchedule() {
  return useMutation<void, Error, number>({
    // A lost response does not prove that the manual run was not queued.
    retry: false,
    mutationFn: async (scheduleId) => {
      const response = await apiFetch(`/api/reports/schedules/${scheduleId}/run`, { method: "POST" })
      if (!response.ok) throw new Error(await response.text())
    },
  })
}

export function useUpdateOwnerReportSchedule() {
  return useMutation<void, Error, { scheduleId: number; input: Partial<OwnerReportScheduleInput> & { nextRun?: string } }>({
    mutationFn: async ({ scheduleId, input }) => {
      const response = await apiFetch(`/api/reports/schedules/${scheduleId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      })
      if (!response.ok) throw new Error(await response.text())
    },
  })
}

export function useOwnerReportScheduleRecipients(organizationId: bigint, enabled = true) {
  return useQuery<Array<{ userIdentity?: string; user_identity?: string }>>({
    queryKey: [OWNER_REPORTS_QUERY_KEY, "schedule-recipients", rqBigIntKey(organizationId)],
    enabled,
    queryFn: async () => {
      const response = await apiFetch("/api/reports/schedules/recipients")
      if (!response.ok) throw new Error("Failed to fetch owner-report recipients")
      return response.json() as Promise<Array<{ userIdentity?: string; user_identity?: string }>>
    },
  })
}

/**
 * Invalidate the owner-reports catalog query.
 */
export function invalidateOwnerReportsCatalog(queryClient: {
  invalidateQueries: (options: { queryKey: string[] }) => Promise<void>
}) {
  return queryClient.invalidateQueries({ queryKey: [OWNER_REPORTS_QUERY_KEY, "catalog"] })
}
