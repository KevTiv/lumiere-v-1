import { isQuickCreateHref } from "./quick-create"

const RECENT_STORAGE_PREFIX = "lumiere-recent-commands"
const MAX_RECENT_ITEMS = 8

export interface RecentCommandItem {
  label: string
  href: string
}

export function recentCommandsStorageKey(organizationId: number | null | undefined): string {
  return organizationId != null && organizationId > 0
    ? `${RECENT_STORAGE_PREFIX}:org:${organizationId}`
    : RECENT_STORAGE_PREFIX
}

export function readRecentCommands(organizationId?: number | null): RecentCommandItem[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(recentCommandsStorageKey(organizationId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is RecentCommandItem =>
          item &&
          typeof item.label === "string" &&
          typeof item.href === "string" &&
          item.href.startsWith("/") &&
          !item.href.startsWith("//") &&
          !isQuickCreateHref(item.href),
      )
      .slice(0, MAX_RECENT_ITEMS)
  } catch {
    return []
  }
}

export function pushRecentCommand(
  item: RecentCommandItem,
  organizationId?: number | null,
): RecentCommandItem[] {
  const existing = readRecentCommands(organizationId).filter((entry) => entry.href !== item.href)
  const next = [item, ...existing].slice(0, MAX_RECENT_ITEMS)
  try {
    window.localStorage.setItem(recentCommandsStorageKey(organizationId), JSON.stringify(next))
  } catch {
    // ignore storage failures
  }
  return next
}
