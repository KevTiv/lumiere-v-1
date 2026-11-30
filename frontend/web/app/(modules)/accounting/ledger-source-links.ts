import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"
import { z } from "zod"

export type LedgerSourceScope = {
  resource: "account_move" | "account_move_line"
  recordId: string
  companyId: string
}

const id = z.custom<string>(validHistoryId)
const rowNumber = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const sourceLink = z
  .object({
    id,
    documentId: id,
    documentCompanyId: id.nullable(),
    versionId: id,
    sheet: z.string().min(1),
    firstRow: rowNumber,
    lastRow: rowNumber,
  })
  .refine(({ firstRow, lastRow }) => lastRow >= firstRow)

const sourceLinks = z.object({
  schemaVersion: z.literal(1),
  resource: z.enum(["account_move", "account_move_line"]),
  recordId: id,
  companyId: id,
  canAttach: z.boolean(),
  data: z.array(sourceLink),
})

export type LedgerSourceLink = z.infer<typeof sourceLink>

export function ledgerSourcePath(scope: LedgerSourceScope) {
  return `/api/history/records/${scope.resource}/${scope.recordId}/source-links`
}

export function parseLedgerSourceLinks(
  payload: unknown,
  scope: LedgerSourceScope,
) {
  const parsed = sourceLinks.safeParse(payload)
  if (
    !parsed.success ||
    parsed.data.resource !== scope.resource ||
    parsed.data.recordId !== scope.recordId ||
    parsed.data.companyId !== scope.companyId ||
    parsed.data.data.some(
      ({ documentCompanyId }) =>
        documentCompanyId !== null && documentCompanyId !== scope.companyId,
    )
  ) {
    throw new Error("Invalid ledger source response")
  }
  return { canAttach: parsed.data.canAttach, data: parsed.data.data }
}

export function sameLedgerSource(a: LedgerSourceLink, b: LedgerSourceLink) {
  return (
    a.id === b.id &&
    a.documentId === b.documentId &&
    a.versionId === b.versionId &&
    a.documentCompanyId === b.documentCompanyId &&
    a.sheet === b.sheet &&
    a.firstRow === b.firstRow &&
    a.lastRow === b.lastRow
  )
}
