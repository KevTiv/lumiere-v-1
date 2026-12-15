import { isQuickCreateHref } from "./quick-create"

const RECENT_STORAGE_PREFIX = "lumiere-recent-commands"
const MAX_RECENT_ITEMS = 8

// Workflow keys are resolved against the live, authorized catalog on every open.
// Never persist a search, a record reference, a translated label or a workflow URL.
export function readRecentWorkflowKeys(scope: string): string[] {
  if (!scope || typeof window === "undefined") return []
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(`${RECENT_STORAGE_PREFIX}:workflows:${scope}`) ?? "[]")
    if (!Array.isArray(stored)) return []
    return [...new Set(stored.filter((key): key is string => typeof key === "string"))].slice(0, MAX_RECENT_ITEMS)
  } catch {
    return []
  }
}

export function rememberWorkflow(scope: string, key: string) {
  if (!scope) return
  const keys = [key, ...readRecentWorkflowKeys(scope).filter((entry) => entry !== key)]
  try {
    window.localStorage.setItem(`${RECENT_STORAGE_PREFIX}:workflows:${scope}`, JSON.stringify(keys.slice(0, MAX_RECENT_ITEMS)))
  } catch {
    // Storage is optional for navigation.
  }
}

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
