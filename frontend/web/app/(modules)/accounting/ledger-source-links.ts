import { validHistoryId } from "@lumiere/query-hooks/hooks/account-move-history-model"

export type LedgerSourceScope = {
  resource: "account_move" | "account_move_line"
  recordId: string
  companyId: string
}

export type LedgerSourceLink = {
  id: string
  documentId: string
  documentCompanyId: string | null
  versionId: string
  sheet: string
  firstRow: number
  lastRow: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isSourceLink(
  value: unknown,
  companyId: string,
): value is LedgerSourceLink {
  return (
    isRecord(value) &&
    validHistoryId(value.id) &&
    validHistoryId(value.documentId) &&
    validHistoryId(value.versionId) &&
    (value.documentCompanyId === null ||
      value.documentCompanyId === companyId) &&
    typeof value.sheet === "string" &&
    value.sheet.length > 0 &&
    typeof value.firstRow === "number" &&
    Number.isSafeInteger(value.firstRow) &&
    value.firstRow > 0 &&
    typeof value.lastRow === "number" &&
    Number.isSafeInteger(value.lastRow) &&
    value.lastRow >= value.firstRow
  )
}

export function ledgerSourcePath(scope: LedgerSourceScope) {
  return `/api/history/records/${scope.resource}/${scope.recordId}/source-links`
}

export function parseLedgerSourceLinks(
  payload: unknown,
  scope: LedgerSourceScope,
) {
  if (
    !isRecord(payload) ||
    payload.schemaVersion !== 1 ||
    payload.resource !== scope.resource ||
    payload.recordId !== scope.recordId ||
    payload.companyId !== scope.companyId ||
    typeof payload.canAttach !== "boolean" ||
    !Array.isArray(payload.data) ||
    !payload.data.every((item) => isSourceLink(item, scope.companyId))
  ) {
    throw new Error("Invalid ledger source response")
  }
  return { canAttach: payload.canAttach, data: payload.data }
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
