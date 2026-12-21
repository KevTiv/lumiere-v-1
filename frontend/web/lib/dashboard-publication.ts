import { z } from "zod"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

// Query rows can arrive in either the SDK or the SQL field spelling.
type AudienceSource = {
  shareWith?: unknown
  share_with?: unknown
  shareWithGroups?: unknown
  share_with_groups?: unknown
}

type DashboardSource = AudienceSource & {
  companyId?: unknown
  company_id?: unknown
  widgetIds?: unknown
  widget_ids?: unknown
  metadata?: unknown
}

type WidgetSource = {
  id?: unknown
  name?: unknown
  model?: unknown
  domain?: unknown
  configuration?: unknown
  width?: unknown
  isActive?: unknown
  is_active?: unknown
  positionX?: unknown
  position_x?: unknown
  positionY?: unknown
  position_y?: unknown
}

export const LAYOUT_PREFIX = "lumiere.dashboard-layout/v1:"
export const DASHBOARD_WIDTHS = [4, 6, 8, 12] as const
const placement = z.object({
  widgetId: z.string().regex(/^[1-9]\d*$/),
  width: z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(12)]),
})
const versions = z
  .array(
    z.object({
      revision: z.number().int().nonnegative().safe(),
      placements: z.array(placement).min(1).max(100),
    }),
  )
  .max(20)
export type DashboardPlacement = z.infer<typeof placement>
export type DashboardRevision = z.infer<typeof versions>[number]

function readHistory(value: unknown): DashboardRevision[] | null {
  if (typeof value !== "string" || !value.startsWith(LAYOUT_PREFIX)) return []
  try {
    const history = versions.parse(JSON.parse(value.slice(LAYOUT_PREFIX.length)).versions)
    return history.every(
      (entry, index) =>
        (!index || entry.revision === history[index - 1]!.revision + 1) &&
        new Set(entry.placements.map((row) => row.widgetId)).size === entry.placements.length,
    )
      ? history
      : null
  } catch {
    return null
  }
}

function exactId(value: unknown) {
  const id = parseStrictU64(value)
  return id && id.toString() === String(value) ? id.toString() : ""
}

export function dashboardAudience(row: AudienceSource) {
  const users = row.shareWith ?? row.share_with
  const groups = row.shareWithGroups ?? row.share_with_groups
  if (!Array.isArray(users) || !Array.isArray(groups)) return null
  const expectedUsers = users.map((id) => String(id).toLowerCase().replace(/^0x/, ""))
  const expectedGroups = groups.map(exactId)
  if (expectedUsers.some((id) => !/^[0-9a-f]{64}$/.test(id)) || expectedGroups.includes(""))
    return null
  return { expectedUsers, expectedGroups }
}

/** A saved order never authorizes or resurrects a widget. New attachments
 * keep their initial size until the next publication. */
export function reconcilePlacements(current: DashboardPlacement[], saved: DashboardPlacement[]) {
  const remaining = new Map(current.map((item) => [item.widgetId, item]))
  return [...saved.filter((item) => remaining.delete(item.widgetId)), ...remaining.values()]
}

export function publishedDashboard(dashboard: DashboardSource, widgets: readonly WidgetSource[]) {
  const ids = dashboard.widgetIds ?? dashboard.widget_ids
  const widgetIds = Array.isArray(ids) ? ids.map(exactId) : []
  const byId = new Map(widgets.map((widget) => [exactId(widget.id), widget]))
  const rows = widgetIds.flatMap((id) => {
    const widget = id && byId.get(id)
    return widget && widget.isActive !== false && widget.is_active !== false ? [widget] : []
  })
  const history = readHistory(dashboard.metadata)
  const latest = history?.at(-1)
  const audience = dashboardAudience(dashboard)
  const defaults = rows
    .sort(
      (a, b) =>
        Number(a.positionY ?? a.position_y ?? 0) - Number(b.positionY ?? b.position_y ?? 0) ||
        Number(a.positionX ?? a.position_x ?? 0) - Number(b.positionX ?? b.position_x ?? 0),
    )
    .map((row): DashboardPlacement => {
      const width = Number(row.width ?? 6)
      return {
        widgetId: String(row.id),
        width: width >= 10 ? 12 : width >= 8 ? 8 : width >= 6 ? 6 : 4,
      }
    })
  const placements = reconcilePlacements(defaults, latest?.placements ?? [])
  const revision = latest?.revision ?? 0
  const complete =
    !!history &&
    widgetIds.length > 0 &&
    rows.length === widgetIds.length &&
    placements.length === widgetIds.length
  return {
    revision,
    placements,
    audience,
    history: history?.slice(0, -1).reverse() ?? [],
    complete,
    canPublish:
      complete &&
      !!audience &&
      !!(dashboard.companyId ?? dashboard.company_id) &&
      widgetIds.length <= 100,
    fingerprint: JSON.stringify([revision, placements, audience]),
    widgets: placements.map(
      ({ widgetId, width }, positionY) => ({
        ...byId.get(widgetId),
        width,
        positionX: 0,
        positionY,
      }),
    ),
  }
}

export type PublishedDashboard = ReturnType<typeof publishedDashboard>

export function parseDashboardAudience(users: unknown, groups: unknown) {
  const values = (value: unknown) => [
    ...new Set(
      String(value ?? "")
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ]
  return dashboardAudience({ shareWith: values(users), shareWithGroups: values(groups) })
}

export function viewerDashboard(
  team: PublishedDashboard,
  saved: readonly { source: string; widgetId: string; width: number }[],
) {
  if (!saved.length) return team
  const personal = saved.flatMap((item) => {
    const row = placement.safeParse(item)
    return item.source === "saved" && row.success ? [row.data] : []
  })
  const placements = reconcilePlacements(team.placements, personal)
  const byId = new Map(team.widgets.map((row) => [String(row.id), row]))
  return {
    ...team,
    placements,
    widgets: placements.map(
      ({ widgetId, width }, positionY) => ({
        ...byId.get(widgetId),
        width,
        positionX: 0,
        positionY,
      }),
    ),
  }
}
