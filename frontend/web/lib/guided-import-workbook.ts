import { z } from "zod"
import { apiFetch } from "@/lib/api-fetch"

export const salesWorkbookQueryKey = "sale-order-workbooks"
const path = "/api/import/sale-order-workbooks"
const identifier = z.string().regex(/^[a-f0-9]{32}$/)
const orderId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const checksum = z.string().regex(/^[0-9a-f]{64}$/)
const revision = z.number().safe().nonnegative()
const rowKey = z.string().min(1)
const sourceRow = z.number().safe().positive().nullish()
const savedRow = z.object({ rowKey, orderId, sourceRow, status: z.string().optional() })
const source = z.object({ sourceSha256: checksum, sheetName: z.string().nullish(), fileName: z.string().nullish() })

const workbook = source.extend({
  id: identifier,
  name: z.string().min(1),
  rowKeyColumn: z.string().min(1),
  revision,
  mapping: z.record(z.string()),
  rows: z.array(savedRow),
})
const proposal = source.extend({
  workbookReviewSha256: checksum.nullish(),
  workbookReview: z.object({
    containsVba: z.boolean(),
    formulas: z.array(z.object({ cell: z.string(), formula: z.string(), savedValue: z.string(), sharedFrom: z.string().optional() })).max(50_000),
  }).nullish(),
  workbookId: identifier,
  proposalId: identifier,
  expectedRevision: revision,
  rowKeyColumn: z.string().nullish(),
  rows: z.array(z.object({
    rowKey,
    orderId: orderId.nullish(),
    sourceRow,
    state: z.enum(["new", "changed", "unchanged", "missing", "conflict"]),
    message: z.string().nullish(),
    changes: z.array(z.object({ field: z.string(), before: z.string().nullable(), after: z.string(), erp: z.string().nullish() })).optional(),
  })),
}).refine(value => !value.workbookReviewSha256 || (value.workbookReview != null && !value.workbookReview.containsVba), "Workbook review evidence is missing or unsupported")
const receipt = source.extend({ workbookId: identifier, revision, rows: z.array(savedRow), jobId: orderId.optional() })

export type SaleOrderWorkbook = z.infer<typeof workbook>
export type WorkbookRevisionProposal = z.infer<typeof proposal>
export type WorkbookRevisionReceipt = z.infer<typeof receipt>
const pointer = z.object({ workbookId: identifier, proposalId: identifier })
export type WorkbookProposalPointer = z.infer<typeof pointer>

export function workbookSourceHref(companyId: number, workbookId: string, revision: number, sourceSha256: string) {
  const query = new URLSearchParams({ companyId: String(companyId), revision: String(revision), sha256: sourceSha256 })
  return `${path}/${encodeURIComponent(workbookId)}/source?${query}`
}

export function readWorkbookProposalPointer(storage: Pick<Storage, "getItem">, scopeKey: string): WorkbookProposalPointer | null {
  const raw = storage.getItem(`${scopeKey}:workbook-proposal`)
  return raw ? pointer.parse(JSON.parse(raw)) : null
}

export function retainWorkbookProposalPointer(storage: Pick<Storage, "getItem" | "setItem">, scopeKey: string, proposal: WorkbookProposalPointer) {
  const { workbookId, proposalId } = pointer.parse(proposal)
  const prior = readWorkbookProposalPointer(storage, scopeKey)
  if (prior && (prior.workbookId !== workbookId || prior.proposalId !== proposalId))
    throw new Error("Open or discard the pending workbook proposal before starting another revision.")
  const key = `${scopeKey}:workbook-proposal`
  const raw = JSON.stringify({ workbookId, proposalId })
  storage.setItem(key, raw)
  if (storage.getItem(key) !== raw) throw new Error("The workbook proposal could not be retained.")
}

export function clearWorkbookProposalPointer(storage: Pick<Storage, "getItem" | "removeItem">, scopeKey: string, expected?: WorkbookProposalPointer) {
  const prior = expected ? readWorkbookProposalPointer(storage, scopeKey) : null
  if (expected && prior && (prior.workbookId !== expected.workbookId || prior.proposalId !== expected.proposalId)) return
  storage.removeItem(`${scopeKey}:workbook-proposal`)
}

async function workbookRequest<T>(url: string, schema: z.ZodType<T>, args?: object, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(url, args ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
    signal,
    cache: "no-store",
  } : { signal, cache: "no-store" })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null
    throw new Error(typeof body?.error === "string" ? body.error : `Workbook request failed (${response.status})`)
  }
  const parsed = schema.safeParse(await response.json())
  if (!parsed.success) throw new Error("The workbook response could not be verified.")
  return parsed.data
}

export async function listSaleOrderWorkbooks(companyId: number, signal: AbortSignal) {
  const result = await workbookRequest(`${path}?companyId=${encodeURIComponent(String(companyId))}`, z.object({
    workbooks: z.array(workbook),
  }), undefined, signal)
  return result.workbooks
}

export async function readSaleOrderWorkbook(companyId: number, workbookId: string, signal: AbortSignal) {
  const id = identifier.parse(workbookId)
  const { workbook: saved } = await workbookRequest(
    `${path}/${id}?companyId=${encodeURIComponent(String(companyId))}`,
    z.object({ workbook }),
    undefined,
    signal,
  )
  if (saved.id !== id) throw new Error("The returned workbook does not match the saved reference.")
  return saved
}

export type PreviewSaleOrderWorkbook = {
  companyId: number
  sourceAdmissionId: string
  fileName: string
  rowKeyColumn: string
  mapping: Record<string, string>
} & (
  | { workbookId: string; expectedRevision: number; name?: never }
  | { name: string; expectedRevision: 0; workbookId?: never }
)

/** Only the admission ID and mapping are sent. The server extracts the reviewed source rows. */
export async function previewSaleOrderWorkbook(args: PreviewSaleOrderWorkbook) {
  const result = await workbookRequest(`${path}/preview`, proposal, args)
  if ((args.workbookId && args.workbookId !== result.workbookId) || result.expectedRevision !== args.expectedRevision) {
    throw new Error("The proposal does not match the selected workbook revision.")
  }
  return result
}

export async function readSaleOrderWorkbookProposal(companyId: number, saved: WorkbookProposalPointer, signal: AbortSignal) {
  const { workbookId, proposalId } = pointer.parse(saved)
  const url = `${path}/${encodeURIComponent(workbookId)}/proposals/${encodeURIComponent(proposalId)}?companyId=${encodeURIComponent(String(companyId))}`
  const result = await workbookRequest(url, proposal, undefined, signal)
  if (result.workbookId !== workbookId || result.proposalId !== proposalId) throw new Error("The recovered workbook proposal does not match the saved reference.")
  return result
}

export async function applySaleOrderWorkbook(companyId: number, approved: WorkbookRevisionProposal, reviewedWorkbookSha256?: string) {
  if ((approved.workbookReviewSha256 ?? undefined) !== reviewedWorkbookSha256) throw new Error("Review the saved workbook values before applying this revision.")
  const result = await workbookRequest(`${path}/${encodeURIComponent(approved.workbookId)}/apply`, receipt, {
    companyId,
    proposalId: approved.proposalId,
    ...(reviewedWorkbookSha256 ? { reviewedWorkbookSha256 } : {}),
  })
  if (result.workbookId !== approved.workbookId ||
      result.sourceSha256 !== approved.sourceSha256 ||
      result.revision !== approved.expectedRevision + 1) {
    throw new Error("The receipt does not match the approved workbook revision.")
  }
  return result
}

/** Keep identifiers as text and report their positions in the parsed source for correction. */
export function workbookKeyIssues(headers: readonly string[], rows: readonly (readonly string[])[], column: string) {
  const index = headers.indexOf(column)
  if (index < 0 || headers.lastIndexOf(column) !== index) return { invalidColumn: true, blank: [], duplicate: [], tooLong: [] }
  const firstRows = new Map<string, number>()
  const blank: number[] = []
  const duplicate = new Set<number>()
  const tooLong: number[] = []
  for (const [offset, row] of rows.entries()) {
    const key = row[index]?.trim() ?? ""
    const number = offset + 2
    if (!key) blank.push(number)
    else if ([...key].length > 128) tooLong.push(number)
    else {
      const first = firstRows.get(key)
      if (first === undefined) firstRows.set(key, number)
      else {
        duplicate.add(first)
        duplicate.add(number)
      }
    }
  }
  return { invalidColumn: false, blank, duplicate: [...duplicate].sort((a, b) => a - b), tooLong }
}
