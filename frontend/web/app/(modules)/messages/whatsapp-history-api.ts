import type {
  HistoryEvent,
  HistoryFilter,
  HistoryImport,
  HistoryItem,
  HistoryList,
  HistoryModule,
  HistoryReview,
  HistoryScope,
} from "./whatsapp-history-types"

function failure(status: number) {
  return Object.assign(new Error("WhatsApp history request failed"), { status })
}

// Explicit scope avoids serializing an entire HistoryItem, including evidence,
// when a module only needs to reference a receipt.
function scopeOf({ organizationId, companyId, actorId }: HistoryScope) {
  return { organizationId, companyId, actorId }
}

async function request(scope: HistoryScope, payload: object) {
  const body = JSON.stringify({ ...scopeOf(scope), ...payload })
  if (new TextEncoder().encode(body).length > 20 * 1024 * 1024) throw failure(413)
  const response = await fetch("/api/messaging/whatsapp/history", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body,
  })
  if (!response.ok) throw failure(response.status)
  return response
}

function confirmed(scope: HistoryScope, item: HistoryItem) {
  if (
    item.actorId !== scope.actorId ||
    item.companyId !== scope.companyId ||
    item.organizationId !== scope.organizationId ||
    !/^[1-9]\d{0,18}$/.test(item.id)
  )
    throw failure(403)
  return item
}

export async function listHistory(scope: HistoryScope, filters: HistoryFilter = {}): Promise<HistoryList> {
  const response = await request(scope, { action: "list", filters })
  const data: HistoryList = await response.json()
  data.items.forEach((row) => confirmed(scope, row))
  return data
}

export async function importHistory(
  scope: HistoryScope,
  input: HistoryImport,
): Promise<{ inserted: number; duplicates: number; updated: number }> {
  return (await request(scope, { action: "import", input })).json()
}

export async function reviewHistory(scope: HistoryScope, actions: HistoryReview[]): Promise<void> {
  await request(scope, { action: "review", actions })
}

export async function historyAudit(scope: HistoryScope, id: string): Promise<HistoryEvent[]> {
  return (await request(scope, { action: "audit", id })).json()
}

export async function downloadHistoryAttachment(scope: HistoryScope, id: string): Promise<void> {
  const response = await request(scope, { action: "download", id })
  if (response.headers.get("content-type") !== "application/octet-stream") throw failure(422)
  const url = URL.createObjectURL(await response.blob())
  try {
    const link = document.createElement("a")
    link.href = url
    link.download =
      response.headers.get("content-disposition")?.match(/filename="([a-z0-9.-]+)"/i)?.[1] ?? "attachment.bin"
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

const destinations: Record<HistoryModule, string> = {
  calendar: "/calendar?",
  task: "/calendar?tab=activities&",
  inventory: "/inventory?",
  purchasing: "/purchasing?",
  attendance: "/hr?",
  expense: "/expenses?",
  payment: "/accounting?",
  pos: "/pos?tab=admin&",
  other: "",
}
export function historyHref(item: HistoryItem) {
  const module = item.proposal.module
  if (item.attachment && item.attachment.scan !== "clean") return ""
  if (item.status !== "approved" || !destinations[module] || !/^[1-9]\d{0,18}$/.test(item.id)) return ""
  return destinations[module] + (module === "pos" ? "cashReportMessageId=history-" : "whatsappHistory=") + item.id
}

export async function readApproved(
  scope: HistoryScope,
  id: string,
  modules: HistoryModule[],
  revision?: number,
): Promise<HistoryItem> {
  const response = await request(scope, { action: "handoff", id, modules, revision })
  const item = confirmed(scope, await response.json())
  if (
    item.id !== id ||
    !modules.includes(item.proposal.module) ||
    item.status !== "approved" ||
    (revision != null && item.revision !== revision)
  )
    throw failure(409)
  return item
}

export async function verifyHistoryUse(item: HistoryItem): Promise<void> {
  await request(item, { action: "verify", id: item.id, revision: item.revision, module: item.proposal.module })
}

export async function recordHistoryUse(item: HistoryItem, recordId: bigint | string): Promise<void> {
  const id = String(recordId)
  if (!/^[1-9]\d{0,19}$/.test(id)) throw failure(400)
  await request(item, {
    action: "apply",
    id: item.id,
    revision: item.revision,
    module: item.proposal.module,
    recordId: id,
  })
}

// An interrupted expense may already own the reservation. Renew only for the
// original actor and revision. If it expired, reacquire using the same snapshot.
// This function never dispatches, replays or confirms an expense command.
export async function resumeExpenseHistory(
  scope: HistoryScope,
  id: string,
  revision: number,
): Promise<HistoryItem> {
  const snapshot = await readApproved(scope, id, ["expense"])
  if (snapshot.revision !== revision) throw failure(409)
  try {
    await verifyHistoryUse(snapshot)
    return snapshot
  } catch (error) {
    if (!(error instanceof Error && "status" in error && error.status === 409)) throw error
    return readApproved(scope, id, ["expense"], revision)
  }
}

export async function readHistoryOcr(
  scope: HistoryScope,
  id: string,
): Promise<{ text: string; truncated: boolean }> {
  return (await request(scope, { action: "ocr", id })).json()
}

export async function retryHistoryReceipt(scope: HistoryScope, id: string, extract: boolean): Promise<void> {
  await request(scope, { action: "retry", id, extract })
}
