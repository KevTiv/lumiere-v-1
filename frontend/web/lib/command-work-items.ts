import { moduleTabHref, proposalRecordPageHref } from "@lumiere/erp-shared/record-links"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { fetchExactImportJob } from "@lumiere/query-hooks/hooks/import-jobs"
import { parseWorkBoardPage, workBoardQueryPath, type WorkBoardScope } from "@lumiere/query-hooks/hooks/work-board-model"
import { matchRecordCommand } from "@lumiere/ui/lib/record-command"
import { apiFetch } from "./api-fetch"
import { readCommandResponse, searchAuthoritativeRecord } from "./command-record-search"

const commands = [
  { key: "reviewApproval", surface: "approvals", label: "Review approval", aliases: "review approval|approval request" },
  { key: "importJob", surface: "settings", label: "Open import job", aliases: "import job|open import job" },
  { key: "reviewProposal", surface: "proposals", label: "Review proposal", aliases: "review proposal|open proposal" },
] as const

export function parseWorkItemCommand(query: string, t: (key: string, options: { defaultValue: string }) => string) {
  return matchRecordCommand(query, commands.map((command) => {
    const key = `commandPalette.workflows.${command.key}`
    const label = t(`${key}.label`, { defaultValue: command.label })
    const translated = t(`${key}.aliases`, { defaultValue: command.aliases })
    return {
      ...command,
      label,
      aliases: [label, ...command.aliases.split("|"), ...translated.split("|")],
    }
  }))
}

export type WorkItemMatch = NonNullable<ReturnType<typeof parseWorkItemCommand>>
type WorkItemScope = Pick<WorkBoardScope, "organizationId" | "companyId" | "actorIdentity">
type WorkItemResult = { href: string; detail: string } | { href: string; ambiguous: true }

/** Match only current, scoped server records. Opening a result never decides or resubmits it. */
export async function resolveWorkItem(
  { command, reference }: WorkItemMatch,
  scope: WorkItemScope,
  signal: AbortSignal,
  fetcher = apiFetch,
): Promise<WorkItemResult | null> {
  signal.throwIfAborted()
  const { companyId } = scope
  const id = parseRecordId(reference.replace(/^#/, ""))?.toString()
  if (command.key === "reviewProposal") {
    if (!id && /^#?\d+$/.test(reference)) return null
    const lookup = id ? { recordId: id } : { label: reference }
    const result = await searchAuthoritativeRecord("proposals", companyId, lookup, signal, fetcher)
    if (result.status === "empty") return null
    if (result.status === "ambiguous") return { href: moduleTabHref("proposals", "proposals"), ambiguous: true }
    return { href: proposalRecordPageHref(result.id), detail: id ? `#${id}` : `${reference} · #${result.id}` }
  }
  if (!id) return null
  if (command.key === "importJob") {
    const [job] = await fetchExactImportJob(companyId, id, (path) =>
      fetcher(path, { cache: "no-store", signal }),
    ).catch((error: unknown) => {
      if (error instanceof Error && "status" in error && (error.status === 403 || error.status === 404)) return []
      throw error
    })
    if (!job) return null
    return { href: `/settings/import-jobs/${id}?companyId=${companyId}`, detail: `#${id}` }
  }

  const board: WorkBoardScope = { ...scope, authorizationKey: "command-palette", scope: "finance", view: "eligible" }
  const response = await fetcher(`${workBoardQueryPath(board)}&taskId=${id}`, { cache: "no-store", signal })
  if (response.status === 403 || response.status === 404) return null
  if (!response.ok) throw new Error("Approval search unavailable")
  const { data, nextCursor } = parseWorkBoardPage(await readCommandResponse(response), board)
  const task = data[0]
  if (!task || data.length !== 1 || nextCursor !== null || String(task.id) !== id) return null
  return {
    href: `/approvals?taskId=${id}&taskCompany=${companyId}`,
    detail: task.workSourceTitle ? `#${id} · ${task.workSourceTitle}` : `#${id}`,
  }
}
