import { z } from "zod"
import type { ChatMessageSourceRef } from "@lumiere/ui"
import { apiFetch } from "./api-fetch"
import { readWorkbookDirectory, workbookImportHref } from "./sales-workbook-activity"

const identifier = z.string().regex(/^[0-9a-f]{32}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const revision = z.number().safe().positive()
const base = z.object({ workbookId: identifier, expectedRevision: revision, sourceSha256: digest })
const result = z.discriminatedUnion("status", [
  base.extend({ status: z.literal("unchanged") }),
  base.extend({ status: z.literal("prepared"), proposal: base.extend({ proposalId: identifier,
    rows: z.array(z.object({ state: z.enum(["new", "changed", "unchanged", "missing", "conflict"]) })),
  }) }),
])

type WorkbookSelector = { id: string } | { name: string }
type Reply = { content: string; sources: ChatMessageSourceRef[] }

export function requestedWorkbookReview(text: string): WorkbookSelector | undefined {
  const match = /^(?:check|prepare)(?: the)?(?: connected)?(?: sales)? workbook\s+(?:"([^"\r\n]{1,120})"|#?([a-f0-9]{32}))(?: for (?:changes|review))?[.!?]?$/i.exec(text.trim())
  if (match?.[2]) return { id: match[2].toLowerCase() }
  if (match?.[1]?.trim()) return { name: match[1].trim() }
  return undefined
}

export async function prepareWorkbookReview(companyId: number, workbookId: string, signal?: AbortSignal, expectedRevision?: number) {
  const response = await apiFetch("/api/ai/workbooks/prepare", {
    method: "POST", cache: "no-store", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyId, workbookId }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new Error(z.object({ error: z.string() }).safeParse(payload).data?.error ?? "The workbook could not be prepared for review.")
  const data = result.parse(payload)
  if (data.workbookId !== workbookId || (expectedRevision != null && data.expectedRevision !== expectedRevision) || (data.status === "prepared" && (
    data.proposal.workbookId !== workbookId || data.proposal.expectedRevision !== data.expectedRevision ||
    data.proposal.sourceSha256 !== data.sourceSha256
  ))) throw new Error("The returned proposal does not match the selected workbook revision.")
  return data
}

export async function prepareAssistantWorkbook(selector: WorkbookSelector, scope: { companyId: number; organizationId: number }, signal?: AbortSignal): Promise<Reply> {
  let workbookId: string
  let expectedRevision: number | undefined
  if ("id" in selector) {
    workbookId = selector.id
  } else {
    const page = await readWorkbookDirectory(scope, selector.name, "", signal)
    const matches = page.workbooks.filter(book => book.name === selector.name)
    if (matches.length !== 1 || page.hasMore) {
      return {
        content: "Choose the workbook in Connected Sales workbooks, or specify its workbook ID.",
        sources: [{ kind: "activity", trust: "persisted", label: "Connected Sales workbooks",
          href: `/documents/workbooks?companyId=${scope.companyId}` }],
      }
    }
    workbookId = matches[0]!.id
    expectedRevision = matches[0]!.revision
  }
  const prepared = await prepareWorkbookReview(scope.companyId, workbookId, signal, expectedRevision)
  const isReady = prepared.status === "prepared"
  const href = workbookImportHref(scope.companyId, workbookId, isReady ? prepared.proposal.proposalId : null)
  let content = "The linked file matches the approved Sales workbook revision."
  if (isReady) {
    const counts = { new: 0, changed: 0, missing: 0, unchanged: 0, conflict: 0 }
    for (const row of prepared.proposal.rows) counts[row.state]++
    content = `The proposal contains ${counts.new} new, ${counts.changed} changed, ${counts.missing} missing and ${counts.unchanged} unchanged rows. `
    if (counts.conflict === 1) content += "1 conflicting row needs review before this revision can be applied."
    else if (counts.conflict > 1) content += `${counts.conflict} conflicting rows need review before this revision can be applied.`
    else content += "Open the proposal to review it before applying it to Sales."
  }
  return { content, sources: [{ kind: "activity", trust: "persisted", entity_type: "sales_workbook", entity_id: workbookId,
    label: isReady ? "Review proposed changes" : "Open connected workbook", href }] }
}
