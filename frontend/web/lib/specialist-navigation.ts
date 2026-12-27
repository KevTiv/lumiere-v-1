import { parseHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { validBusinessHistoryEventId } from "@lumiere/query-hooks/hooks/business-history-model"
import {
  getProductSurface,
  getProductSurfaceForPathname,
  isFirstOrgPathAdmitted,
} from "@lumiere/ui/lib/product-surface-catalog"
import { isWorkspaceSurfaceVisible, type WorkspaceProfile } from "@lumiere/ui/lib/workspace-profile"
import { historyActivitySelection } from "./history-activity-navigation"

export const FORENSICS_SOURCES = [
  { id: "accounting", label: "nav.accounting", permission: "module:accounting" },
  { id: "sales", label: "nav.sales", permission: "module:sales" },
  { id: "purchasing", label: "nav.purchasing", permission: "module:purchasing" },
  { id: "inventory", label: "nav.inventory", permission: "module:inventory" },
] as const

export const MAP_SOURCES = {
  fleet: { layer: "vehicle", resource: "fleet_vehicle" },
  warehouse: { layer: "warehouse", resource: "warehouse" },
  pos: { layer: "pos", resource: "pos_terminal" },
} as const

export function selectedMapLayer(requested: string | null, canRead: SpecialistAccess["canRead"]) {
  const match = Object.entries(MAP_SOURCES).find(([, source]) => source.layer === requested)
  if (!match) return null
  const [id, source] = match
  const module = getProductSurface(id).requiredCapability
  return module && canRead(module) && canRead(source.resource) ? source.layer : null
}

type Tool = "map" | "ai-action-drafts" | "trackers" | "forensics" | "presentation-preview"
type Destination = { tool: Tool; reads: string[]; params?: URLSearchParams }
export type SpecialistOrigin = { pathname: string; search: string; scope: string }

export interface SpecialistAccess {
  profile: WorkspaceProfile
  firstOrg: boolean
  admin: boolean
  ready: boolean
  identity: string | null
  organizationId?: number
  companyId?: number | null
  companyIds?: readonly number[]
  canRead(resource: string): boolean
}

function destination(source: string, search: URLSearchParams, companyId: number): Destination | null {
  const tab = search.get("tab")
  if (search.get("history") === "activity") {
    const area = source === "warehouse" || source === "products" ? "inventory" : source
    if (!FORENSICS_SOURCES.some(({ id }) => id === area)) return null
    const params = new URLSearchParams({ area })
    const selection = historyActivitySelection(search)
    if (selection) {
      if (selection.companyId !== String(companyId) || !validBusinessHistoryEventId(selection.eventId))
        return null
      params.set("historyCompany", selection.companyId)
      params.set("historyEvent", selection.eventId)
    }
    return { tool: "forensics", reads: ["admin:audit-log", "business_history"], params }
  }
  if (source === "approvals" || (source === "ai-harness" && tab === "red-action-drafts")) {
    return { tool: "ai-action-drafts", reads: [] }
  }
  if (
    (source === "fleet" && (!tab || tab === "fleet-vehicles")) ||
    ((source === "inventory" || source === "warehouse") && tab === "warehouses") ||
    (source === "pos" && tab === "admin")
  ) {
    const { layer, resource } = source === "inventory" ? MAP_SOURCES.warehouse : MAP_SOURCES[source]
    return { tool: "map", reads: [resource], params: new URLSearchParams({ layer }) }
  }
  if (source === "reports" && (!tab || tab === "dashboard" || tab === "reports")) {
    const params = new URLSearchParams()
    const period = search.get("period")
    const zone = search.get("periodTimeZone")
    if (period) {
      if (!parseHistoryPeriod(period)) return null
      params.set("period", period)
    }
    if (zone) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone })
      } catch {
        return null
      }
      params.set("periodTimeZone", zone)
    }
    return { tool: "trackers", reads: ["dashboard_widget"], params }
  }
  if (source === "accounting" && tab === "journal-entries") {
    return { tool: "presentation-preview", reads: ["account_move"] }
  }
  return null
}

/** Contextual navigation only. Destination APIs still authorize all reads and fields. */
export function specialistHandoff(pathname: string, search: string, access: SpecialistAccess) {
  const { identity, organizationId, companyId, companyIds, ready, admin, canRead } = access
  if (
    !ready ||
    !identity ||
    !organizationId ||
    organizationId < 1 ||
    !companyId ||
    companyId < 1 ||
    !companyIds?.includes(companyId)
  )
    return null

  const owner = getProductSurfaceForPathname(pathname)
  if (!owner || !isWorkspaceSurfaceVisible(access.profile, owner.id)) return null
  const next = destination(owner.id, new URLSearchParams(search), companyId)
  if (!next) return null
  // Only Activity can originate from a record page. Never accept a raw return URL.
  if (pathname !== owner.href && (next.tool !== "forensics" || !/^\/[\w-]+(?:\/[\w-]+)+$/.test(pathname)))
    return null
  const target = getProductSurface(next.tool)
  if (
    !target.href ||
    (access.firstOrg &&
      (!isFirstOrgPathAdmitted(pathname, admin, false) || !isFirstOrgPathAdmitted(target.href, admin, false)))
  )
    return null
  for (const surface of [owner, target]) {
    if (surface.requiredRole === "organization-admin" && !admin) return null
    if (surface.requiredCapability && !canRead(surface.requiredCapability)) return null
  }
  if (!next.reads.every(canRead)) return null

  return {
    tool: next.tool,
    href: target.href + (next.params?.size ? "?" + next.params.toString() : ""),
    origin: { pathname, search, scope: JSON.stringify([identity, organizationId, companyId]) },
  }
}

export function specialistReturnHref(origin: SpecialistOrigin, pathname: string, access: SpecialistAccess) {
  const next = specialistHandoff(origin.pathname, origin.search, access)
  if (!next || next.origin.scope !== origin.scope || getProductSurface(next.tool).href !== pathname)
    return null
  return origin.pathname + (origin.search ? "?" + new URLSearchParams(origin.search).toString() : "")
}
