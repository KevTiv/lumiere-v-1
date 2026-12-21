import { z } from "zod"
import { apiFetch } from "./api-fetch"

export const workbookEventLabels = {
  connected: "Workbook connected",
  review_prepared: "Revision prepared for review",
  revision_applied: "Revision applied to Sales",
  remote_linked: "Original file linked",
  remote_pulled: "Original file retrieved",
  remote_published: "Updated original published",
  remote_change_reported: "Original file change reported",
} as const

const identifier = z.string().regex(/^[0-9a-f]{32}$/)
const positiveDecimal = z.string().regex(/^[1-9]\d{0,19}$/)
const activityEvent = z.object({
  position: positiveDecimal,
  workbookId: identifier,
  name: z.string().min(1).max(512),
  kind: z.enum(["connected", "review_prepared", "revision_applied", "remote_linked", "remote_pulled", "remote_published", "remote_change_reported"]),
  revision: z.number().int().nonnegative().nullable(),
  proposalId: identifier.nullable(),
  occurredAt: z.string().datetime(),
  reviewAvailable: z.boolean().optional(),
  approvedSha256: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
  jobId: z.string().regex(/^[1-9]\d{0,19}$/).nullish(),
})
const page = z.object({
  organizationId: positiveDecimal,
  companyId: positiveDecimal,
  events: z.array(activityEvent).max(50),
  hasMore: z.boolean(),
})

export type WorkbookActivityEvent = z.infer<typeof activityEvent>

export function workbookReviewHref(companyId: number, event: WorkbookActivityEvent): string {
  return workbookImportHref(companyId, event.workbookId,
    event.kind === "review_prepared" && event.reviewAvailable !== false ? event.proposalId : null)
}

export function workbookImportHref(companyId: number | string, workbookId: string, proposalId?: string | null): string {
  const params = new URLSearchParams({ section: "imports", workbookId, companyId: String(companyId) })
  if (proposalId) params.set("proposalId", proposalId)
  return `/settings?${params}#guided-import`
}

const directoryPage = z.object({
  organizationId: positiveDecimal, companyId: positiveDecimal, hasMore: z.boolean(),
  workbooks: z.array(z.object({ id: identifier, name: z.string(), revision: z.number().int().positive() })).max(50),
})

export async function readWorkbookDirectory(
  scope: { companyId: number; organizationId: number }, search: string, after = "", signal?: AbortSignal,
) {
  const params = new URLSearchParams({ companyId: String(scope.companyId), search, after })
  const response = await apiFetch(`/api/sales-workbook-directory?${params}`, { signal, cache: "no-store" })
  if (!response.ok) throw new Error("Cannot read workbook directory")
  const data = directoryPage.parse(await response.json())
  if (data.companyId !== String(scope.companyId) || data.organizationId !== String(scope.organizationId)) {
    throw new Error("Workbook directory scope changed")
  }
  return data
}

export async function readWorkbookActivity(organizationId: number, companyId: number, signal?: AbortSignal, after?: string) {
  const params = new URLSearchParams({ companyId: String(companyId) })
  if (after !== undefined) params.set("after", after)
  const response = await apiFetch(`/api/sales-workbook-activity?${params}`, { signal, cache: "no-store" })
  if (!response.ok) throw new Error("Workbook activity is unavailable for this company.")
  const data = page.parse(await response.json())
  if (data.companyId !== String(companyId) || data.organizationId !== String(organizationId)) {
    throw new Error("Workbook activity belongs to another company.")
  }
  let previous = after === undefined ? undefined : BigInt(after)
  for (const event of data.events) {
    const position = BigInt(event.position)
    if (previous !== undefined && position !== previous + (after === undefined ? -1n : 1n)) {
      throw new Error("Workbook activity is out of sequence.")
    }
    previous = position
  }
  return data
}
