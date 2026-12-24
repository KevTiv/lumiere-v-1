import type {
  EntityAction,
  EntityActionConfirmation,
  EntityRow,
  EntityTableConfig,
} from "../../lib/entity-view-types"
import type { ListLocation } from "../../lib/workspace-position"
import { TABLE_PAGE_SIZE } from "../../components/table-pager"

export const PAGE_SIZE = TABLE_PAGE_SIZE
/** Rows-per-page choices offered under every table. */
export const ENTITY_TABLE_PAGE_SIZES = [10, 25, 50, 100] as const
export const LOADING_ROW_COUNT = 5

export interface EntityTableProps {
  listLocation?: ListLocation
  config: EntityTableConfig
  /** Stable within the module page. Never include a user, company or record ID. */
  listId?: string
  /** Stable list identity for density when saved filters are not enabled. */
  densityKey?: string
  data: EntityRow[]
  /** Row key value highlighted as the ERP AI focus target */
  aiFocusRowKey?: string
  onRowClick?: (row: EntityRow) => void
  className?: string
  isLoading?: boolean
  /** Current URL or parent-owned filters, applied as transient overlays. */
  initialFilters?: Record<string, string>
  /** Clears a parent-owned filter at its source rather than persisting a local override. */
  onInitialFilterClear?: (key: string) => void
  /** Explicitly enable export for a reviewed list. Export is fail-closed by default. */
  allowExport?: boolean
  /** Narrowing applied above the table (a KPI tile): counts as an active filter for the empty state. */
  externalFilter?: { active: boolean; onClear?: () => void }
  /** Optional assistant shortcut shown below primary/secondary CTAs on first-time empty states. */
  emptyAssistantAction?: { label?: string; onClick: () => void }
  /** Render the outer bordered card frame around the table. Set false when already wrapped inside a Card. */
  framed?: boolean
}

export interface PendingConfirmState {
  permission?: EntityAction["permission"]
  confirm: EntityActionConfirmation
  rows: EntityRow[]
  run: () => void
}

export interface ActiveFilterChip {
  reactKey: string
  testIdKey: string
  label: string
  ariaLabel: string
  disabled: boolean
  onClear: () => void
}

export interface ToolbarActionGroup {
  label: string
  actions: EntityAction[]
}

/** "Status" → "All statuses", "Priority" → "All priorities". */
export function allFilterLabel(label: string): string {
  const lower = label.toLowerCase()
  let plural: string
  if (/[^aeiou]y$/.test(lower)) plural = `${lower.slice(0, -1)}ies`
  else if (/(s|x|z|ch|sh)$/.test(lower)) plural = `${lower}es`
  else plural = `${lower}s`
  return `All ${plural}`
}

export function resolveColumnAlign(
  column: EntityTableConfig["columns"][number],
): "left" | "center" | "right" | undefined {
  return column.align ?? (column.type === "currency" || column.type === "number" ? "right" : undefined)
}

export function readPersistedFilters(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {}

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        allowedKeys.has(entry[0]) && typeof entry[1] === "string",
    ),
  )
}
