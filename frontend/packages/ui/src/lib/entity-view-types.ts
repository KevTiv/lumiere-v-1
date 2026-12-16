import type { ComponentType, ReactNode } from "react"
import type { Action, PermissionCheckResult, Resource } from "./rbac-types"

export type FieldWidth = "full" | "1/2" | "1/3" | "2/3" | "1/4"

/** Canonical structural row accepted by generic entity surfaces. */
export interface EntityRow {
  [field: string]: unknown
}

/** Optional RBAC gate for entity UI surfaces (columns, fields, actions). */
export interface EntitySurfacePermission {
  resource: Resource
  action: Action
}

export type EntityPermissioned = {
  permission?: EntitySurfacePermission
}

export type EntityPermissionChecker = (
  resource: Resource,
  action: Action,
) => PermissionCheckResult

/** Items without `permission` are always visible (backwards compatible). */
export function isEntitySurfaceVisible<T extends EntityPermissioned>(
  item: T,
  checkPermission: EntityPermissionChecker,
): boolean {
  if (!item.permission) return true
  return checkPermission(item.permission.resource, item.permission.action).allowed
}

/** Filter a list of permissioned entity UI items; undefined input → empty array. */
export function filterEntitySurface<T extends EntityPermissioned>(
  items: T[] | undefined,
  checkPermission: EntityPermissionChecker,
): T[] {
  if (!items) return []
  return items.filter((item) => isEntitySurfaceVisible(item, checkPermission))
}

export type ColumnType =
  | "text"
  | "number"
  | "currency"
  | "date"
  | "datetime"
  | "relative-date"
  | "badge"
  | "status"
  | "avatar"
  | "progress"
  | "boolean"
  | "percent"
  /** Long-form text written in `RichTextarea`: one plain line in tables, formatted in detail views. */
  | "markdown"
  | "custom"

export type BadgeVariant = "default" | "secondary" | "destructive" | "outline" | "success" | "warning" | "info"

// ─── Column (table view) ────────────────────────────────────────────────────

/** Column allocations in rem, including cell padding. */
export interface EntityColumnLayout {
  min?: number
  preferred?: number
  max?: number
  /** Relative share of space left after preferred widths are met. */
  grow?: number
  /** Numeric values limit the preview to this many lines and disclose the full text if clipped. */
  wrap?: "nowrap" | "wrap" | 1 | 2 | 3
}

export interface EntityColumn extends EntityPermissioned {
  key: string
  label: string
  /** Short table heading. Keep label for accessibility, settings and exports. */
  shortLabel?: string
  type?: ColumnType
  align?: "left" | "center" | "right"
  /** Tailwind min-width class e.g. "min-w-32" */
  width?: string
  layout?: EntityColumnLayout
  /** Start hidden in a new view; users can enable it through the Columns menu. */
  defaultHidden?: boolean
  sortable?: boolean
  /** Map raw value → badge variant key (semantic names resolved in the table renderer) */
  badgeVariants?: Record<string, string>
  /** Map raw value → display label for type="badge" */
  badgeLabels?: Record<string, string>
  /** Additional exact cell values to match for a free-text query. Never changes the selected filter. */
  searchValues?: (query: string) => readonly string[]
  /**
   * For `type: "currency"`: the row field holding the row's currency, an ISO 4217 code (e.g. "EUR")
   * or a currency id that the surrounding `CurrencyFormatProvider` can look up. Falls back to the
   * provider's default currency, then USD.
   */
  currencyKey?: string
  /** Secret or masked values (e.g. statutory IDs): never written by the table's CSV export. */
  sensitive?: boolean
  /** Override rendering entirely */
  render?: (value: unknown, row: EntityRow) => ReactNode
  /** Optional contextual explanation popover rendered next to the column header label. */
  help?:
    | string
    | {
        title?: string
        description: string
        formula?: string
      }
  /** Makes the cell editable in place (double-click). The caller owns the write. */
  inlineEdit?: EntityInlineEdit
}

export interface EntityInlineEdit {
  /**
   * `textarea` is multi-line plain text and `markdown` edits with the rich text editor; for both,
   * Enter inserts a newline and Cmd/Ctrl+Enter saves.
   */
  kind: "text" | "number" | "select" | "textarea" | "markdown"
  /** Choices for `kind: "select"`. */
  options?: Array<{ value: string; label: string }>
  /** Rows the cell may be edited on (e.g. only drafts). Defaults to every row. */
  canEdit?: (row: EntityRow) => boolean
  /** Persists the new value; a rejection puts the old value back and shows the error. */
  save: (row: EntityRow, value: string | number) => Promise<unknown>
}

// ─── Filter ─────────────────────────────────────────────────────────────────

export interface EntityFilter {
  key: string
  label: string
  type: "select" | "text"
  options?: Array<{ value: string; label: string }>
  /** Resolve older saved and linked values when reading this field, without rewriting the saved view. */
  normalizeValue?: (value: string) => string
  placeholder?: string
  /**
   * Shows the options as a multi-select facet (checkboxes with row counts) instead of a single
   * select. Rows matching any ticked option pass.
   */
  faceted?: boolean
}

// ─── Action ─────────────────────────────────────────────────────────────────

export interface EntityAction extends EntityPermissioned {
  id: string
  label: string
  icon?: ComponentType<{ className?: string }>
  variant?: "default" | "outline" | "ghost" | "destructive"
  /** If true, button is disabled when no rows are selected */
  requiresSelection?: boolean
  /** Groups routine toolbar actions in a menu, after the existing permission filter. */
  toolbarGroup?: { id: string; label: string }
  /**
   * Presentation-only state gate: when rows are selected and this returns false the button is
   * disabled. Never a permission check — the server re-validates every command.
   */
  isApplicable?: (selectedRows: EntityRow[]) => boolean
  /**
   * Which selections the action accepts, for actions with `requiresSelection`. "single" (the
   * default) is disabled while more than one row is selected, so an action that only reads the
   * first row never silently ignores the rest; "multiple" receives every selected row.
   */
  selection?: "single" | "multiple"
  /** Ask before running: the table shows this dialog and only calls `onClick` on confirm. */
  confirm?: EntityActionConfirmation
  /** Toast shown when `onClick` completes without throwing. */
  successMessage?: string
  /**
   * Return the promise of the work: the table keeps the button pending until it settles and
   * reports a rejection as an error toast. Actions that handle their own errors may swallow them.
   */
  onClick: (selectedRows: EntityRow[]) => void | Promise<unknown>
}

/** An entry of a row's "⋯" menu; it acts on that one row. */
export interface EntityRowAction extends EntityPermissioned {
  id: string
  label: string
  icon?: ComponentType<{ className?: string }>
  /** Styles the item as destructive (delete, cancel). */
  destructive?: boolean
  /**
   * Surfaces this action as a hover/focus-revealed next-step CTA in the row's trailing action cell
   * (always visible on coarse touch pointers). Non-destructive and applicable rows only.
   */
  quickAction?: boolean
  /** Presentation-only: false disables the item for this row. */
  isApplicable?: (row: EntityRow) => boolean
  confirm?: EntityActionConfirmation
  successMessage?: string
  onClick: (row: EntityRow) => void | Promise<unknown>
}

export interface EntityActionConfirmation {
  title: string
  /** Text, or a function of the selected rows for wording that depends on the selection. */
  description: string | ((selectedRows: EntityRow[]) => string)
  confirmLabel: string
  cancelLabel: string
}

// ─── Table view config ───────────────────────────────────────────────────────

export interface EntityTableConfig {
  mode: "table"
  columns: EntityColumn[]
  /** Key used for row identity (for selection) */
  rowKey?: string
  /** Expose one checked record to page actions. Clears on hidden, multiple or unmounted selections. */
  onSingleSelectionChange?: (key: unknown) => void
  /** When set, filter UI state is persisted in localStorage under this key. */
  listViewKey?: string
  /** Explicitly enable export for a reviewed list. Defaults to false. */
  allowExport?: boolean
  searchable?: boolean
  searchPlaceholder?: string
  searchKeys?: string[]
  filters?: EntityFilter[]
  actions?: EntityAction[]
  /**
   * When true, clicking a row toggles selection (for bulk actions).
   * Defaults to true only if an action has `requiresSelection: true`.
   * Set false when toolbar actions (e.g. import) should not hijack row clicks.
   */
  rowSelectionToggleOnClick?: boolean
  /** Shows row checkboxes even without selection actions (e.g. to export the selection). */
  selectable?: boolean
  /** Per-row "⋯" menu in a trailing column. */
  rowActions?: EntityRowAction[]
  /** Optional assistant shortcut shown below primary/secondary CTAs on first-time empty states. */
  emptyAssistantAction?: {
    label?: string
    onClick: () => void
  }
  emptyMessage?: string
  emptyState?: {
    title?: string
    description?: string
    actionLabel?: string
    onAction?: () => void
    icon?: ReactNode
    /** Gates `onAction`: without it the CTA is replaced by `readOnlyMessage`. */
    permission?: EntitySurfacePermission
    /** `id` of an `actions` entry used as the primary CTA; it reuses that action's permission and handler. */
    primaryActionId?: string
    /** `id` of an `actions` entry offered next to the primary CTA, e.g. a CSV import. */
    secondaryActionId?: string
    /** A short "why this matters" or "learn how" line under the CTAs. */
    learnHint?: string
    /** A read-only destination for an alternative record collection. */
    relatedLink?: { href: string; label: string; description: string }
    /** Shown instead of the CTA when the user may not create records. */
    readOnlyMessage?: string
  }
}

// ─── Detail field (read-only display) ───────────────────────────────────────

export interface EntityDetailField extends EntityPermissioned {
  key: string
  label: string
  type?: ColumnType
  width?: FieldWidth
  badgeVariants?: Record<string, string>
  badgeLabels?: Record<string, string>
  /** For `type: "currency"`: the record field naming its currency (an ISO code or a currency id). */
  currencyKey?: string
  render?: (value: unknown, record: EntityRow) => ReactNode
  /**
   * Makes the field editable where it is read (click, or Enter/Space when focused). The caller
   * owns the write; a successful save offers Undo.
   */
  inlineEdit?: EntityInlineEdit
}

export interface EntityDetailSection {
  id: string
  title?: string
  description?: string
  fields: EntityDetailField[]
}

export interface EntityDetailConfig {
  mode: "detail"
  sections: EntityDetailSection[]
}

// ─── Board view config ───────────────────────────────────────────────────────

export interface EntityBoardCardConfig {
  titleKey: string
  /** Display title when the raw `titleKey` value is not what the table shows (e.g. a formatted name). */
  title?: (row: EntityRow) => string
  fields?: EntityColumn[]
  footerFields?: EntityColumn[]
  render?: (row: EntityRow) => ReactNode
}

export interface EntityBoardConfig {
  mode: "board"
  groupKey: string
  rowKey?: string
  card: EntityBoardCardConfig
  emptyColumnMessage?: string
  /** Title of the read-only board's catch-all column for rows whose state has no column. */
  otherColumnLabel?: string
  /** Placeholder of the read-only board's search box. */
  searchPlaceholder?: string
}

// ─── Pivot view config ───────────────────────────────────────────────────────

export interface EntityPivotConfig {
  /** Keys to group by: filter keys with options, or columns with badge labels. */
  groupKeys: string[]
  /** Numeric column keys that are summed per group (the first one is graphed). */
  measureKeys: string[]
  /** Row field holding the row's currency; when present and mixed, a note is shown. */
  currencyKey?: string
  labels: {
    groupBy: string
    columnsBy: string
    none: string
    count: string
    total: string
    empty: string
    noData: string
    /** Receives the currencies found on the rows. */
    mixedCurrencies: (currencies: string[]) => string
    chartTitle: (measure: string) => string
    /** Label of the CSV export button; defaults to "Export CSV". */
    exportCsv?: string
  }
}

// ─── Table + board hybrid ────────────────────────────────────────────────────

export interface EntityTableBoardViewConfig {
  mode: "table-or-board"
  table: EntityTableConfig
  board: Omit<EntityBoardConfig, "mode">
  /** Labels for the table/kanban view toggle */
  viewToggleLabels?: {
    table: string
    board: string
    /** Only needed when `pivot` is set. */
    pivot?: string
    ariaLabel?: string
  }
  /** Offers a third, summary (pivot) view in the toggle. */
  pivot?: EntityPivotConfig
  /** Default surface when the tab opens */
  defaultView?: "table" | "board"
}

// ─── Top-level config ────────────────────────────────────────────────────────

export interface EntityViewConfig {
  id: string
  /** Canonical SpacetimeDB entity_type for AI context / live snapshots (snake_case). */
  entityType?: string
  title: string
  description?: string
  /** Optional assistant shortcut shown below primary/secondary CTAs on first-time empty states. */
  emptyAssistantAction?: {
    label?: string
    onClick: () => void
  }
  view: EntityTableConfig | EntityDetailConfig | EntityBoardConfig | EntityTableBoardViewConfig
}

/** Extract the table portion of an entity view for list runtime config merging. */
export function entityTableConfigFromView(
  view: EntityViewConfig["view"],
): EntityTableConfig {
  if (view.mode === "table") return view
  if (view.mode === "table-or-board") return view.table
  throw new Error(`Expected table or table-or-board view, got ${view.mode}`)
}
