import type { ErpSessionState } from "@lumiere/erp-session"

/** Session state can choose a view or a focus target, never supply a row or permissions. */
export function workspaceOwner(session: ErpSessionState, permissionsReady = true) {
  const { identity, organizationId, activeCompanyReady, activeCompanyId, companyIds } = session
  const companyId = activeCompanyId ?? (companyIds?.length === 1 ? companyIds[0] : undefined)
  if (!identity || !permissionsReady || activeCompanyReady === false || !organizationId || !companyId ||
    (companyIds && !companyIds.includes(companyId))) return undefined
  return JSON.stringify([identity, organizationId, companyId])
}

export interface ListLocation {
  owner: string
  route: string
  sort?: string
  onSort: (sort: string) => void
}

export function listLocation(owner: string, pathname: string, tab: string, query: string, onSort: ListLocation["onSort"]): ListLocation {
  const params = new URLSearchParams(query)
  const sort = params.getAll("listSort")
  // The URL may carry unrelated actions. Only changes to the queue invalidate the anchor.
  const filters = ["filter", "period", "periodTimeZone", "ownerQueue", "kpi", "listSort"].map(key => params.getAll(key))
  return { owner, route: JSON.stringify([pathname, tab, filters]), sort: sort.length === 1 ? sort[0] : undefined, onSort }
}

export function listSorting(value: string | undefined, columns: readonly { key: string; sortable?: boolean }[]) {
  const match = /^([a-zA-Z_][\w.]{0,80})\.(asc|desc)$/.exec(value ?? "")
  if (!match || !columns.some(column => column.sortable && column.key === match[1])) return []
  return [{ id: match[1]!, desc: match[2] === "desc" }]
}
