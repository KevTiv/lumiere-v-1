"use client"

import Link from "next/link"
import { useState, useMemo, useEffect, useLayoutEffect, useRef, type MouseEvent } from "react"
import { useTableDensity } from "../hooks/use-table-density"
import { TableDensityControl } from "../composed/table-density-control"
import { ListToolbar, ListToolbarFields, ListToolbarField, ListToolbarActions, ListToolbarSettings, ListToolbarSettingsTrigger } from "../composed/list-toolbar"
import { useWorkspaceProfile } from "../lib/workspace-profile-context"
import { useTranslation, i18n } from "@lumiere/i18n"
import { cn } from "../lib/utils"
import type {
  EntityAction,
  EntityActionConfirmation,
  EntityRow,
  EntityRowAction,
  EntityTableConfig,
} from "../lib/entity-view-types"
import { filterEntitySurface } from "../lib/entity-view-types"
import { useRBAC } from "../lib/rbac-context"
import { useCurrencyFormat } from "../lib/currency-context"
import {
  BOUNDED_TABLE_ROW_COUNT,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortButton,
} from "../components/table"
import { Input } from "../components/input"
import { Button } from "../components/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/alert-dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"
import { TABLE_PAGE_SIZE, TablePager } from "../components/table-pager"
import { EmptyStateCard } from "../components/empty-state-card"
import { decideListEmptyState, resolveEmptyCtas, type ResolvedEmptyCta } from "../lib/list-empty-state"
import { Skeleton } from "../components/skeleton"
import { Checkbox } from "../components/checkbox"
import { showWorkflowToast } from "../lib/workflow-toast"
import { listScroller, useListReturn } from "./use-list-return"
import { listSorting, type ListLocation } from "../lib/workspace-position"
import { commitRecordListFor, readListAnchor, rememberRecordList } from "../lib/record-list-context"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/tooltip"
import { ExplainPopover } from "../components/contextual-help"
import { Kbd } from "../components/kbd"
import { Search, ArrowUp, ArrowDown, ArrowUpDown, Bookmark, ChevronDown, Columns3, FileDown, Trash2, X, Inbox, SearchX, Loader2, MoreHorizontal } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"
import { EntityFacetFilter } from "./entity-facet-filter"
import {
  radixSelectControlledValue,
  radixSelectItemValue,
  storedValueFromRadixSelect,
} from "../forms/utils/radix-select-empty-value"
import {
  formatEntityFieldValue,
  getRowField,
} from "../lib/entity-row-utils"
import { unwrapEntityValue } from "../lib/entity-row-values"
import { markdownToPlainText } from "../lib/markdown"
import { useEntityTableExport } from "./use-entity-table-export"
import { decodeFacetValues, rowFilterValue } from "../lib/entity-table-engine"
import { useEntityTable } from "./use-entity-table"
import { InlineEditCell } from "./inline-edit-cell"
import {
  EMPTY_TABLE_VIEW,
  countRowsBy,
  groupRowsBy,
  readTableView,
  tableViewStorageKey,
  readSavedFilters,
  removeSavedFilter,
  sumRowsByCurrency,
  savedFiltersStorageKey,
  toggleHiddenColumn,
  upsertSavedFilter,
  type EntityTableViewState,
  type SavedTableFilter,
} from "../lib/entity-table-view"
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover"
import { asEntityCellTextLink, EntityCellText } from "./entity-cell-text"
import { ACTION_COLUMN_REM, allocateEntityColumnWidths, SELECTION_COLUMN_REM } from "./entity-table-layout"

const PAGE_SIZE = TABLE_PAGE_SIZE
/** Rows-per-page choices offered under every table. */
export const ENTITY_TABLE_PAGE_SIZES = [10, 25, 50, 100] as const
const LOADING_ROW_COUNT = 5

interface EntityTableProps {
  listLocation?: ListLocation
  config: EntityTableConfig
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
}

/** "Status" → "All statuses", "Priority" → "All priorities". */
export function allFilterLabel(label: string): string {
  const lower = label.toLowerCase()
  let plural: string
  if (/[^aeiou]y$/.test(lower)) plural = `${lower.slice(0, -1)}ies`
  else if (/(s|x|z|ch|sh)$/.test(lower)) plural = `${lower}es`
  else plural = `${lower}s`
  return i18n.t("ui.entityViews.entityTable.allFilter", { label: i18n.resolvedLanguage?.startsWith("en") ? plural : label })
}

function resolveColumnAlign(
  column: EntityTableConfig["columns"][number],
): "left" | "center" | "right" | undefined {
  return column.align ?? (column.type === "currency" || column.type === "number" ? "right" : undefined)
}

function readPersistedFilters(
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

export function EntityTable({
  config,
  densityKey,
  data,
  aiFocusRowKey,
  onRowClick,
  className,
  isLoading = false,
  listLocation,
  initialFilters,
  onInitialFilterClear,
  allowExport,
  externalFilter,
  emptyAssistantAction,
}: EntityTableProps) {
  const { t } = useTranslation()
  const currencyFormat = useCurrencyFormat()
  const { checkPermission } = useRBAC()
  const [anchor] = useState(() => listLocation ? readListAnchor(listLocation) : undefined)
  const [search, setSearch] = useState(config.searchable ? anchor?.search ?? "" : "")
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [persistedFilters, setPersistedFilters] = useState<Record<string, string>>({})
  const [loadedListViewKey, setLoadedListViewKey] = useState<string | null>(null)
  const [pendingActionIds, setPendingActionIds] = useState<ReadonlySet<string>>(new Set())
  const [pageSize, setPageSize] = useState<number>(() =>
    ENTITY_TABLE_PAGE_SIZES.find(size => size === anchor?.pageSize) ?? PAGE_SIZE,
  )

  useEffect(() => {
    if (!config.searchable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return
      }
      if (searchInputRef.current) {
        event.preventDefault()
        searchInputRef.current.focus()
        searchInputRef.current.select()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [config.searchable])
  const persistedFilterKeys = useMemo(
    () => new Set(config.filters?.map((filter) => filter.key) ?? []),
    [config.filters],
  )

  useEffect(() => {
    const key = config.listViewKey
    if (!key || typeof window === "undefined") {
      setPersistedFilters({})
      setLoadedListViewKey(key ?? "")
      return
    }

    let savedFilters: Record<string, string> = {}
    try {
      const raw = window.localStorage.getItem(key)
      if (raw) {
        savedFilters = readPersistedFilters(JSON.parse(raw) as unknown, persistedFilterKeys)
      }
    } catch {
      // ignore corrupt saved filters
    }
    setPersistedFilters(savedFilters)
    setLoadedListViewKey(key)
  }, [config.listViewKey, persistedFilterKeys])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || loadedListViewKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(key, JSON.stringify(persistedFilters))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedListViewKey, persistedFilters])

  const [savedFilters, setSavedFilters] = useState<SavedTableFilter[]>([])
  const [loadedSavedKey, setLoadedSavedKey] = useState<string | null>(null)
  const [newFilterName, setNewFilterName] = useState("")

  useEffect(() => {
    const key = config.listViewKey
    if (!key || typeof window === "undefined") {
      setSavedFilters([])
      setLoadedSavedKey(key ?? "")
      return
    }
    let saved: SavedTableFilter[] = []
    try {
      const raw = window.localStorage.getItem(savedFiltersStorageKey(key))
      if (raw) saved = readSavedFilters(JSON.parse(raw) as unknown, persistedFilterKeys)
    } catch {
      // ignore corrupt saved filters
    }
    setSavedFilters(saved)
    setLoadedSavedKey(key)
  }, [config.listViewKey, persistedFilterKeys])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || loadedSavedKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(savedFiltersStorageKey(key), JSON.stringify(savedFilters))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedSavedKey, savedFilters])

  const filters = useMemo(() => {
    const active = { ...persistedFilters, ...initialFilters }
    for (const { key, normalizeValue } of config.filters ?? []) {
      const value = active[key]
      if (normalizeValue && value && value !== "__all__") active[key] = normalizeValue(value)
    }
    return active
  }, [config.filters, initialFilters, persistedFilters])

  const permittedColumns = useMemo(
    () => filterEntitySurface(config.columns, checkPermission),
    [config.columns, checkPermission],
  )
  const groupableFilters = useMemo(
    () => (config.filters ?? []).filter((filter) => (filter.options?.length ?? 0) > 0),
    [config.filters],
  )
  const defaultView = useMemo((): EntityTableViewState => {
    const hiddenColumns = permittedColumns.filter((column) => column.defaultHidden).map((column) => column.key)
    return hiddenColumns.length > 0 && hiddenColumns.length < permittedColumns.length
      ? { ...EMPTY_TABLE_VIEW, hiddenColumns }
      : EMPTY_TABLE_VIEW
  }, [permittedColumns])
  const [view, setView] = useState<EntityTableViewState>(defaultView)
  const pendingToolbarActionRef = useRef<EntityAction | undefined>(undefined)
  const [loadedViewKey, setLoadedViewKey] = useState<string | null>(null)
  const permittedColumnKeys = useMemo(() => permittedColumns.map((col) => col.key), [permittedColumns])
  const groupKeys = useMemo(() => groupableFilters.map((filter) => filter.key), [groupableFilters])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || typeof window === "undefined") {
      setView(defaultView)
      setLoadedViewKey(key ?? "")
      return
    }
    let saved = defaultView
    try {
      const raw = window.localStorage.getItem(tableViewStorageKey(key))
      if (raw) saved = readTableView(JSON.parse(raw) as unknown, permittedColumnKeys, groupKeys)
    } catch {
      // ignore corrupt saved view
    }
    setView(saved)
    setLoadedViewKey(key)
  }, [config.listViewKey, defaultView, permittedColumnKeys, groupKeys])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || loadedViewKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(tableViewStorageKey(key), JSON.stringify(view))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedViewKey, view])

  const columns = useMemo(
    () => permittedColumns.filter((col) => !view.hiddenColumns.includes(col.key)),
    [permittedColumns, view.hiddenColumns],
  )
  const actions = useMemo(
    () => filterEntitySurface(config.actions, checkPermission),
    [config.actions, checkPermission],
  )
  const rowActions = useMemo(
    () => filterEntitySurface(config.rowActions, checkPermission),
    [config.rowActions, checkPermission],
  )

  const rowKey = config.rowKey ?? "id"

  // Filters with no toolbar control (e.g. `id` from a record link) would otherwise be invisible
  // and impossible to clear.
  const hiddenFilters = Object.entries(filters).filter(
    ([key, value]) => value && value !== "__all__" && !config.filters?.some((f) => f.key === key),
  )

  const {
    table,
    sortedRows: sorted,
    pageRows,
    selectedRows,
    selectedCount,
    currentPage,
    pageCount: totalPages,
    setPage,
    sortedBy,
    toggleSort,
    clearSelection,
  } = useEntityTable({
    columns,
    data,
    rowKey,
    pageSize,
    searchKeys: config.searchKeys,
    routeSorting: listLocation ? {
      value: listSorting(listLocation.sort, columns),
      onChange: ([sort]) => {
        if (sort) listLocation.onSort(`${sort.id}.${sort.desc ? "desc" : "asc"}`)
      },
    } : undefined,
    search,
    filters,
    groupBy: view.groupBy,
  })

  const singleKey =
    selectedCount === 1 && selectedRows.length === 1 ? getRowField(selectedRows[0]!, rowKey) : null
  const onSingleSelectionChange = config.onSingleSelectionChange
  useLayoutEffect(() => {
    if (!onSingleSelectionChange) return
    onSingleSelectionChange(singleKey)
    return () => onSingleSelectionChange(null)
  }, [onSingleSelectionChange, singleKey])

  const groupFilter = groupableFilters.find((filter) => filter.key === view.groupBy)
  const groupCounts = useMemo(
    () => (view.groupBy ? countRowsBy(sorted, view.groupBy) : null),
    [sorted, view.groupBy],
  )
  const currencyColumns = useMemo(() => columns.filter((col) => col.type === "currency"), [columns])
  const groupSums = useMemo(() => {
    const groupKey = view.groupBy
    if (!groupKey) return null
    return new Map(
      currencyColumns.map((col) => [
        col.key,
        sumRowsByCurrency(sorted, groupKey, col.key, col.currencyKey ?? currencyFormat.rowCurrencyKey),
      ] as const),
    )
  }, [sorted, view.groupBy, currencyColumns, currencyFormat.rowCurrencyKey])
  // Rows of the group on top of this page that began on the previous one.
  const continuedGroup = useMemo(() => {
    const groupKey = view.groupBy
    const start = (currentPage - 1) * pageSize
    if (!groupKey || start === 0) return null
    const previous = sorted[start - 1]
    return previous ? rowFilterValue(previous, groupKey) : null
  }, [sorted, view.groupBy, currentPage, pageSize])
  const renderGroups = useMemo(
    () => (view.groupBy ? groupRowsBy(pageRows, view.groupBy) : [{ value: "", rows: pageRows }]),
    [pageRows, view.groupBy],
  )
  const groupLabel = (value: string): string =>
    value === ""
      ? i18n.t("ui.entityViews.entityTable.none")
      : (groupFilter?.options?.find((option) => String(option.value) === value)?.label ?? value)

  const [pendingConfirm, setPendingConfirm] = useState<{
    confirm: EntityActionConfirmation
    rows: EntityRow[]
    run: () => void
  } | null>(null)

  /** Runs the action, keeps its button pending until it settles, and reports failures. */
  const executeAction = async (action: EntityAction, rows: EntityRow[]) => {
    if (pendingActionIds.has(action.id)) return
    setPendingActionIds((prev) => new Set(prev).add(action.id))
    try {
      await action.onClick(rows)
      if (action.successMessage) {
        showWorkflowToast({ kind: "success", title: action.successMessage })
      }
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: `${action.label} failed`,
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setPendingActionIds((prev) => {
        const next = new Set(prev)
        next.delete(action.id)
        return next
      })
    }
  }

  const runAction = (action: EntityAction) => {
    const rows = selectedRows
    if (action.confirm) {
      setPendingConfirm({ confirm: action.confirm, rows, run: () => void executeAction(action, rows) })
    } else {
      void executeAction(action, rows)
    }
  }

  /** Runs a row menu entry; its pending state is keyed by action and row. */
  const executeRowAction = async (action: EntityRowAction, row: EntityRow, pendingId: string) => {
    if (pendingActionIds.has(pendingId)) return
    setPendingActionIds((prev) => new Set(prev).add(pendingId))
    try {
      await action.onClick(row)
      if (action.successMessage) showWorkflowToast({ kind: "success", title: action.successMessage })
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: `${action.label} failed`,
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setPendingActionIds((prev) => {
        const next = new Set(prev)
        next.delete(pendingId)
        return next
      })
    }
  }

  const runRowAction = (action: EntityRowAction, row: EntityRow, rowId: string) => {
    const pendingId = `row:${rowId}:${action.id}`
    if (action.confirm) {
      setPendingConfirm({ confirm: action.confirm, rows: [row], run: () => void executeRowAction(action, row, pendingId) })
    } else {
      void executeRowAction(action, row, pendingId)
    }
  }

  const hasActions = actions.length > 0
  // Row actions only appear once rows are selected; inapplicable ones stay
  // visible but disabled so the selection's state is still explained.
  const selectionActions = actions.filter((action) => action.requiresSelection)
  const toolbarActions = actions.filter((action) => !action.requiresSelection)
  const toolbarGroups = new Map<string, { label: string; actions: EntityAction[] }>()
  for (const action of toolbarActions) {
    if (!action.toolbarGroup) continue
    const group = toolbarGroups.get(action.toolbarGroup.id) ?? { label: action.toolbarGroup.label, actions: [] }
    group.actions.push(action)
    toolbarGroups.set(action.toolbarGroup.id, group)
  }
  const renderActionButton = (action: EntityAction, inDarkBar = false) => {
    const Icon = action.icon
    const isPending = pendingActionIds.has(action.id)
    const needsSingleRow =
      action.requiresSelection === true &&
      (action.selection ?? "single") === "single" &&
      selectedRows.length > 1
    const darkBarClasses = inDarkBar
      ? action.variant === "destructive"
        ? "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90"
        : action.variant === "default"
          ? "border-transparent bg-background text-foreground hover:bg-background/90"
          : "border-background/25 bg-background/10 text-background hover:bg-background/20 hover:text-background"
      : undefined
    return (
      <Button
        key={action.id}
        variant={action.variant ?? "outline"}
        size="sm"
        disabled={
          isPending ||
          needsSingleRow ||
          (selectedRows.length > 0 && action.isApplicable?.(selectedRows) === false)
        }
        title={needsSingleRow ? i18n.t("ui.entityViews.entityTable.selectASingleRecordToUseThisAction") : undefined}
        aria-busy={isPending || undefined}
        onClick={() => runAction(action)}
        className={cn("h-auto min-h-7 max-w-full whitespace-normal text-left", darkBarClasses)}
        data-testid={`entity-action-${action.id}`}
      >
        {isPending ? (
          <Loader2 className="size-4 motion-safe:animate-spin" />
        ) : (
          Icon && <Icon className="size-4" />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{action.label}</span>
      </Button>
    )
  }
  const selectionToggleOnRowClick =
    config.rowSelectionToggleOnClick ??
    (hasActions && actions.some((a) => a.requiresSelection === true))
  const rowsAreInteractive = Boolean(onRowClick || selectionToggleOnRowClick)
  // Rows can be ticked individually, and the whole page at once, whenever the table has actions
  // that run on a selection.
  const showSelectColumn = selectionActions.length > 0 || config.selectable === true || !!onSingleSelectionChange
  const selectColumnCount = showSelectColumn ? 1 : 0
  const rowActionColumnCount = rowActions.length > 0 ? 1 : 0
  const hasQuickRowAction = rowActions.some((action) => action.quickAction === true && !action.destructive)
  const actionColumnRem = hasQuickRowAction ? 10 : ACTION_COLUMN_REM
  const hasColumnLayouts = columns.some((column) => column.layout)
  const fixedTracks = hasColumnLayouts && (isLoading || pageRows.length > 0)
  const bounded = pageRows.length >= BOUNDED_TABLE_ROW_COUNT
  const viewportRef = useRef<HTMLDivElement>(null)
  const [viewportRem, setViewportRem] = useState<number>()

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!fixedTracks || !viewport) return
    const update = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
      if (rem > 0 && viewport.clientWidth > 0) setViewportRem(viewport.clientWidth / rem)
    }
    update()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [fixedTracks])

  useLayoutEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0
  }, [currentPage, pageSize])

  const rowLeftList = useListReturn({
    anchor, location: listLocation, rows: sorted, rowKey, pageSize, page: currentPage, setPage, viewport: viewportRef,
    ready: !isLoading && loadedListViewKey === (config.listViewKey ?? "") && loadedViewKey === (config.listViewKey ?? ""),
  })

  const controlsRem = selectColumnCount * SELECTION_COLUMN_REM + rowActionColumnCount * actionColumnRem
  const trackWidths = useMemo(() =>
    fixedTracks ? allocateEntityColumnWidths(columns, viewportRem == null ? undefined : viewportRem - controlsRem) : [],
  [columns, controlsRem, fixedTracks, viewportRem])
  const tableWidth = trackWidths.reduce((total, width) => total + width, controlsRem)

  const activateRow = (tableRow: (typeof pageRows)[number]) => {
    // A click on the only selected row keeps it selected; untick it with its checkbox.
    if (selectionToggleOnRowClick && !(selectedCount === 1 && tableRow.getIsSelected())) {
      tableRow.toggleSelected()
    }
    onRowClick?.(tableRow.original)
  }

  const handleSort = (columnKey: string, sortable?: boolean) => {
    if (!sortable) return
    toggleSort(columnKey)
  }

  const getSortIcon = (columnKey: string, sortable?: boolean) => {
    if (!sortable) return null
    if (sortedBy?.id !== columnKey) {
      return <ArrowUpDown className="ml-1 h-4 w-4 opacity-50" />
    }
    return !sortedBy.desc ? (
      <ArrowUp className="ml-1 h-4 w-4" />
    ) : (
      <ArrowDown className="ml-1 h-4 w-4" />
    )
  }

  // First-time (nothing exists yet) and no-results (search, filters or a KPI tile hide everything)
  // are different situations: the first onboards, the second offers to clear.
  const emptyKind = decideListEmptyState({
    isLoading,
    totalRows: data.length,
    visibleRows: sorted.length,
    search,
    filters,
    externalFilterActive: externalFilter?.active,
  })
  const resolvedEmptyAssistantAction = emptyAssistantAction ?? config.emptyAssistantAction
  const emptyCtas = resolveEmptyCtas(
    config.emptyState,
    actions,
    (permission) => checkPermission(permission.resource, permission.action).allowed,
  )
  const clearAllFilters = () => {
    setSearch("")
    setPersistedFilters({})
    for (const key of Object.keys(initialFilters ?? {})) onInitialFilterClear?.(key)
    externalFilter?.onClear?.()
  }
  const ctaFromAction = (cta: ResolvedEmptyCta | null, testId?: string) => {
    if (!cta) return undefined
    const action = cta.actionId ? actions.find((a) => a.id === cta.actionId) : undefined
    return {
      label: cta.label,
      testId,
      disabled: action ? pendingActionIds.has(action.id) : false,
      onClick: () => (action ? runAction(action) : cta.onClick?.()),
    }
  }

  // Opening a record from this list (a name link, or a row whose sheet has an Open button) files
  // the keys now shown, in order, so the record page's previous / next follow this list.
  const publishRecordList = (event: Pick<MouseEvent<HTMLElement>, "target">) => {
    try {
      const target = event.target as Element
      const rowId = target.closest<HTMLElement>("[data-record-return-id]")?.dataset.recordReturnId
      if (!rowId) return
      const ids = sorted.map((row) => String(row[rowKey] ?? ""))
      const link = target.closest("a[href]")
      const table = viewportRef.current
      rememberRecordList(ids, undefined, listLocation ? {
        owner: listLocation.owner, route: listLocation.route, search, pageSize, rowId, focus: link ? "link" : "row",
        scrollTop: listScroller(table)?.scrollTop ?? 0,
        scrollLeft: table?.scrollLeft ?? 0,
        tableScrollTop: table?.scrollTop ?? 0,
      } : undefined)
      commitRecordListFor(link?.getAttribute("href") ?? undefined, ids)
    } catch {
      // Navigation must never depend on this.
    }
  }

  // Selected rows go out in the order shown; with no selection, every row matching the search and filters.
  const selectedSet = new Set(selectedRows)
  const { exportCsv } = useEntityTableExport({
    columns,
    selectedRows: selectedSet.size > 0 ? sorted.filter((row) => selectedSet.has(row)) : [],
    filteredRows: sorted,
    listViewKey: config.listViewKey,
  })
  const financeProfile = useWorkspaceProfile() === "finance-alpha"
  const [density, setDensity, densityOverride] = useTableDensity(financeProfile ? (config.listViewKey ?? densityKey) : undefined)
  const exportLabel = t("common.entityView.export", { defaultValue: "Export" })
  const canExport = (allowExport ?? config.allowExport ?? false) && columns.some((col) => !col.sensitive)
  const hasViewSettings = financeProfile || Boolean(config.listViewKey && ((config.filters?.length ?? 0) > 0 || config.searchable)) || groupableFilters.length > 0 || permittedColumns.length > 1
  const canClearFilters = Boolean(search.trim()) || Object.entries(persistedFilters).some(([key, value]) => value && value !== "__all__" && !Object.hasOwn(initialFilters ?? {}, key)) || Boolean(onInitialFilterClear && Object.keys(initialFilters ?? {}).length > 0) || Boolean(externalFilter?.active && externalFilter.onClear)

  const statusSegmentFilter = useMemo(
    () =>
      config.filters?.find(
        (f) =>
          (f.key === "state" || f.key === "status") &&
          (!f.type || f.type === "select") &&
          !f.faceted &&
          (f.options?.length ?? 0) > 0 &&
          (f.options?.length ?? 0) <= 8,
      ) ?? null,
    [config.filters],
  )
  const remainingFilters = useMemo(
    () => (config.filters ?? []).filter((f) => f !== statusSegmentFilter),
    [config.filters, statusSegmentFilter],
  )
  const statusSegmentCounts = useMemo(() => {
    if (!statusSegmentFilter) return null
    const byValue = new Map<string, number>()
    for (const row of data) {
      const key = rowFilterValue(row, statusSegmentFilter.key).toLowerCase()
      byValue.set(key, (byValue.get(key) ?? 0) + 1)
    }
    return byValue
  }, [data, statusSegmentFilter])


  const activeFilterChips = (() => {
    const chips: Array<{
      reactKey: string
      testIdKey: string
      label: string
      ariaLabel: string
      disabled: boolean
      onClear: () => void
    }> = []

    const trimmedSearch = search.trim()
    if (trimmedSearch) {
      const searchLabel = t("common.search", { defaultValue: "Search" })
      chips.push({
        reactKey: "__search__",
        testIdKey: "search",
        label: `${searchLabel}: ${trimmedSearch}`,
        ariaLabel: i18n.t("ui.entityViews.entityTable.clearFilterValue", { value1: searchLabel }),
        disabled: false,
        onClear: () => setSearch(""),
      })
    }

    for (const f of config.filters ?? []) {
      const value = filters[f.key]
      if (!value || value === "__all__") continue
      const optionLabel = (rawVal: string) =>
        f.options?.find((o) => o.value.toLowerCase() === rawVal.toLowerCase())?.label ?? rawVal
      const displayValue = f.faceted
        ? decodeFacetValues(value).map(optionLabel).join(", ")
        : optionLabel(value)
      const isRouteOwned = Object.hasOwn(initialFilters ?? {}, f.key)
      chips.push({
        reactKey: `filter:${f.key}`,
        testIdKey: f.key,
        label: `${f.label}: ${displayValue}`,
        ariaLabel: i18n.t("ui.entityViews.entityTable.clearFilterValue", { value1: f.label }),
        disabled: isRouteOwned && !onInitialFilterClear,
        onClear: () => {
          if (isRouteOwned) {
            onInitialFilterClear?.(f.key)
            return
          }
          setPersistedFilters((prev) => {
            const { [f.key]: _removed, ...rest } = prev
            return rest
          })
        },
      })
    }

    for (const [key, value] of hiddenFilters) {
      const isRouteOwned = Object.hasOwn(initialFilters ?? {}, key)
      chips.push({
        reactKey: `hidden:${key}`,
        testIdKey: key,
        label: `${key}: ${value}`,
        ariaLabel: i18n.t("ui.entityViews.entityTable.clearFilterValue", { value1: key }),
        disabled: isRouteOwned && !onInitialFilterClear,
        onClear: () => {
          if (isRouteOwned) {
            onInitialFilterClear?.(key)
            return
          }
          setPersistedFilters((prev) => {
            const { [key]: _removed, ...rest } = prev
            return rest
          })
        },
      })
    }

    return chips
  })()

  const statusSegmentsControl = statusSegmentFilter ? (() => {
    const rawValue = filters[statusSegmentFilter.key] ?? "__all__"
    const normalizedValue = rawValue.toLowerCase()
    const isAll = !rawValue || rawValue === "__all__"
    const isDisabled = Object.hasOwn(initialFilters ?? {}, statusSegmentFilter.key) && !onInitialFilterClear
    const selectSegment = (nextValue: string) => {
      if (Object.hasOwn(initialFilters ?? {}, statusSegmentFilter.key)) {
        onInitialFilterClear?.(statusSegmentFilter.key)
      }
      setPersistedFilters((prev) => ({
        ...prev,
        [statusSegmentFilter.key]: nextValue,
      }))
    }
    return (
      <div
        role="group"
        aria-label={statusSegmentFilter.label}
        data-testid={`entity-status-segments-${statusSegmentFilter.key}`}
        className="inline-flex h-8 pointer-coarse:h-11 max-w-full items-center gap-0.5 rounded-md bg-muted p-0.5 pointer-coarse:p-0"
      >
        <button
          type="button"
          data-slot="status-segment"
          data-testid={`entity-status-segment-${statusSegmentFilter.key}-__all__`}
          aria-pressed={isAll}
          disabled={isDisabled}
          onClick={() => selectSegment("__all__")}
          className={cn(
            "inline-flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
            isAll
              ? "bg-card text-foreground shadow-xs ring-1 ring-border"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span>{t("common.all", { defaultValue: "All" })}</span>
          <span className={cn("tabular-nums text-[11px]", isAll ? "text-muted-foreground" : "text-muted-foreground/75")}>
            {data.length}
          </span>
        </button>
        {statusSegmentFilter.options?.map((option) => {
          const isActive = !isAll && normalizedValue === option.value.toLowerCase()
          const count = statusSegmentCounts?.get(option.value.toLowerCase()) ?? 0
          return (
            <button
              key={option.value}
              type="button"
              data-slot="status-segment"
              data-testid={`entity-status-segment-${statusSegmentFilter.key}-${option.value}`}
              aria-pressed={isActive}
              disabled={isDisabled}
              onClick={() => selectSegment(option.value)}
              className={cn(
                "inline-flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                isActive
                  ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{option.label}</span>
              <span className={cn("tabular-nums text-[11px]", isActive ? "text-muted-foreground" : "text-muted-foreground/75")}>
                {count}
              </span>
            </button>
          )
        })}
      </div>
    )
  })() : null

  const showExport = canExport && sorted.length > 0
  const listActions = (canClearFilters || showExport || toolbarActions.length > 0) && (
    <ListToolbarActions>
      {canClearFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAllFilters}
          className="ui-list-clear"
          data-testid="entity-clear-filters"
        >
          {t("common.entityView.noResults.clear", { defaultValue: "Clear filters" })}
        </Button>
      )}
      {showExport && (
        <Button
          variant="outline"
          size="sm"
          onClick={exportCsv}
          aria-label={exportLabel}
          className="h-auto min-h-7 max-w-full whitespace-normal"
          data-testid="entity-table-export"
        >
          <FileDown className="size-4" />
          {exportLabel}
        </Button>
      )}
      {toolbarActions.filter((action) => !action.toolbarGroup).map((action) => renderActionButton(action))}
      {Array.from(toolbarGroups, ([id, group]) => (
        <DropdownMenu key={id}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-auto max-w-full whitespace-normal text-start"
              data-testid={`entity-action-group-${id}`}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{group.label}</span>
              <ChevronDown aria-hidden="true" data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-80 max-w-[calc(100vw-2rem)] overflow-y-auto"
            onCloseAutoFocus={(event) => {
              const action = pendingToolbarActionRef.current
              pendingToolbarActionRef.current = undefined
              if (!action) return
              const activeBefore = document.activeElement
              void runAction(action)
              if (document.activeElement && document.activeElement !== activeBefore && document.activeElement !== document.body) {
                event.preventDefault()
              }
            }}
          >
            {group.actions.map((action) => {
              const Icon = action.icon
              const pending = pendingActionIds.has(action.id)
              return <DropdownMenuItem
                key={action.id}
                className="min-h-11"
                disabled={pending || (selectedRows.length > 0 && action.isApplicable?.(selectedRows) === false)}
                aria-busy={pending || undefined}
                variant={action.variant === "destructive" ? "destructive" : "default"}
                onSelect={() => { pendingToolbarActionRef.current = action }}
                data-testid={`entity-action-${action.id}`}
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon ? <Icon className="h-4 w-4" /> : null}
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{action.label}</span>
              </DropdownMenuItem>
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </ListToolbarActions>
  )

  return (
    <TooltipProvider>
      <div
        className={cn("min-w-0 space-y-(--section-gap)", className)}
        data-density={financeProfile ? density : undefined}
        data-testid="entity-table"
        onClickCapture={publishRecordList}
      >
        {rowLeftList && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.entityView.recordLeftList", { defaultValue: "The previous record is no longer in this list." })}
          </p>
        )}
        {activeFilterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="entity-active-filters">
            {activeFilterChips.map((chip) => (
              <button
                key={chip.reactKey}
                type="button"
                data-slot="filter-chip"
                aria-label={chip.ariaLabel}
                data-testid={`entity-active-filter-${chip.testIdKey}`}
                disabled={chip.disabled}
                onClick={chip.onClear}
                className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-dashed border-primary/50 bg-accent/50 px-2 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <span className="min-w-0 truncate [overflow-wrap:anywhere]">{chip.label}</span>
                <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        {(config.searchable || (config.filters?.length ?? 0) > 0 || hasActions || hasViewSettings || canExport) && (
          <ListToolbar data-testid="entity-table-toolbar">
            <ListToolbarFields
              leading={statusSegmentsControl}
              searchHasValue={Boolean(search)}
              search={config.searchable && (
                <ListToolbarField label={t("common.search", { defaultValue: "Search" })}>
                  <div className="relative min-w-0 w-full">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      ref={searchInputRef}
                      aria-label={i18n.t("ui.entityViews.entityTable.searchRecords")}
                      placeholder={config.searchPlaceholder ?? i18n.t("ui.entityViews.entityTable.search")}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className={cn("text-ellipsis pl-9", search ? "pr-10 pointer-coarse:pr-12" : "pr-2 sm:pr-10")}
                    />
                    {search ? (
                      <button
                        type="button"
                        aria-label={t("common.clearSearch", { defaultValue: "Clear search" })}
                        onClick={() => {
                          setSearch("")
                          searchInputRef.current?.focus()
                        }}
                        className="absolute inset-y-0 right-0 flex w-9 pointer-coarse:w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <Kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 sm:inline-flex">
                        /
                      </Kbd>
                    )}
                  </div>
                </ListToolbarField>
              )}
              settings={hasViewSettings && <ListToolbarSettingsTrigger />}
              activeFilterCount={config.filters?.filter(({ key }) => filters[key] && filters[key] !== "__all__").length}
              pinFilters={!onInitialFilterClear && config.filters?.some(({ key }) => Boolean(initialFilters?.[key]))}
              actions={listActions}
            >
            {remainingFilters.map((f) => {
              const raw = filters[f.key] ?? "__all__"
              if (f.faceted && (f.options?.length ?? 0) > 0) {
                return (
                  <ListToolbarField key={f.key} label={f.label}>
                  <EntityFacetFilter
                    filter={f}
                    value={raw}
                    rows={data}
                    disabled={Object.hasOwn(initialFilters ?? {}, f.key) && !onInitialFilterClear}
                    onChange={(val) => {
                      if (Object.hasOwn(initialFilters ?? {}, f.key)) onInitialFilterClear?.(f.key)
                      setPersistedFilters((prev) => ({ ...prev, [f.key]: val }))
                    }}
                  />
                  </ListToolbarField>
                )
              }
              const selectValue =
                raw === "__all__" ? "__all__" : radixSelectControlledValue(raw, f.options)
              return (
                <ListToolbarField key={f.key} label={f.label}>
                <Select
                  value={selectValue}
                  disabled={Object.hasOwn(initialFilters ?? {}, f.key) && !onInitialFilterClear}
                  onValueChange={(val) => {
                    if (Object.hasOwn(initialFilters ?? {}, f.key)) {
                      onInitialFilterClear?.(f.key)
                    }
                    setPersistedFilters((prev) => ({
                      ...prev,
                      [f.key]: val === "__all__" ? "__all__" : storedValueFromRadixSelect(val),
                    }))
                  }}
                >
                  <SelectTrigger className="max-w-full" aria-label={f.label}>
                    <SelectValue placeholder={f.placeholder ?? f.label} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">{allFilterLabel(f.label)}</SelectItem>
                    {f.options?.map((o, idx) => (
                      <SelectItem
                        key={`${radixSelectItemValue(o, idx)}-${idx}`}
                        value={radixSelectItemValue(o, idx)}
                      >
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                </ListToolbarField>
              )
            })}
            </ListToolbarFields>
            {hasViewSettings ? <ListToolbarSettings>
              <div className="flex min-w-0 max-w-full flex-wrap items-end gap-3">
              {financeProfile ? <TableDensityControl value={densityOverride} onChange={setDensity} /> : null}
              {config.listViewKey && ((config.filters?.length ?? 0) > 0 || config.searchable) && (
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-auto min-h-7 max-w-full whitespace-normal"
                        aria-label={i18n.t("ui.entityViews.entityTable.savedFilters")}
                        data-testid="entity-saved-filters"
                      />
                    }
                  >
                    <Bookmark className="mr-2 h-4 w-4" />
                    {i18n.t("ui.entityViews.entityTable.savedFilters")}</PopoverTrigger>
                  <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] space-y-3">
                    {savedFilters.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {i18n.t("ui.entityViews.entityTable.noSavedFiltersYetSetASearchOrFiltersThenSaveThemUnderAName")}</p>
                    ) : (
                      <ul className="space-y-1" data-testid="entity-saved-filter-list">
                        {savedFilters.map((saved) => (
                          <li key={saved.name} className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="min-h-11 min-w-0 flex-1 justify-start"
                              data-testid={`entity-saved-filter-apply-${saved.name}`}
                              onClick={() => {
                                setSearch(saved.search)
                                setPersistedFilters((prev) => ({
                                  ...Object.fromEntries(Object.keys(prev).map((key) => [key, "__all__"])),
                                  ...saved.filters,
                                }))
                              }}
                            >
                              <span className="truncate">{saved.name}</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="min-h-11 min-w-11"
                              aria-label={i18n.t("ui.entityViews.entityTable.deleteSavedFilterValue", { value1: saved.name })}
                              data-testid={`entity-saved-filter-delete-${saved.name}`}
                              onClick={() => setSavedFilters((prev) => removeSavedFilter(prev, saved.name))}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <form
                      className="flex items-center gap-2"
                      onSubmit={(event) => {
                        event.preventDefault()
                        setSavedFilters((prev) =>
                          upsertSavedFilter(prev, { name: newFilterName, search, filters }),
                        )
                        setNewFilterName("")
                      }}
                    >
                      <Input
                        className="min-h-11 min-w-0"
                        aria-label={i18n.t("ui.entityViews.entityTable.nameForTheCurrentFilters")}
                        placeholder={i18n.t("ui.entityViews.entityTable.nameForCurrentFilters")}
                        value={newFilterName}
                        onChange={(event) => setNewFilterName(event.target.value)}
                        data-testid="entity-saved-filter-name"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!newFilterName.trim()}
                        className="min-h-11"
                        data-testid="entity-saved-filter-save"
                      >
                        {i18n.t("common.save")}</Button>
                    </form>
                  </PopoverContent>
                </Popover>
              )}
              {groupableFilters.length > 0 && (
                <ListToolbarField label={t("common.entityView.groupBy", { defaultValue: "Group by" })}>
                <Select
                  value={view.groupBy ?? "__none__"}
                  onValueChange={(val) =>
                    setView((prev) => ({ ...prev, groupBy: val === "__none__" ? null : String(val) }))
                  }
                >
                  <SelectTrigger className="w-40 min-w-0 max-w-full" aria-label={i18n.t("common.entityView.pivotGroupBy")} data-testid="entity-group-by">
                    <SelectValue placeholder={i18n.t("common.entityView.pivotGroupBy")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{i18n.t("ui.entityViews.entityTable.noGrouping")}</SelectItem>
                    {groupableFilters.map((filter) => (
                      <SelectItem key={filter.key} value={filter.key}>
                        {i18n.t("common.entityView.pivotGroupBy")}{" "}{filter.label.toLowerCase()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                </ListToolbarField>
              )}
              {permittedColumns.length > 1 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-auto min-h-7 max-w-full whitespace-normal"
                      aria-label={i18n.t("ui.entityViews.entityTable.chooseColumns")}
                      data-testid="entity-columns"
                    >
                      <Columns3 className="mr-2 h-4 w-4" />
                      {i18n.t("common.entityView.pivotColumnsBy")}</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="max-h-[min(70vh,28rem)] max-w-[calc(100vw-2rem)] overflow-y-auto">
                    <DropdownMenuLabel>{i18n.t("ui.entityViews.entityTable.showColumns")}</DropdownMenuLabel>
                    {permittedColumns.map((col) => (
                      <DropdownMenuCheckboxItem
                        className="min-h-11"
                        key={col.key}
                        checked={!view.hiddenColumns.includes(col.key)}
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={() =>
                          setView((prev) => ({
                            ...prev,
                            hiddenColumns: toggleHiddenColumn(prev.hiddenColumns, col.key, permittedColumnKeys),
                          }))
                        }
                        data-testid={`entity-column-toggle-${col.key}`}
                      >
                        {col.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              </div>
            </ListToolbarSettings> : null}
          </ListToolbar>
        )}


        <div className="overflow-hidden rounded-(--panel-radius) border border-border bg-card">
          <Table
            pagination={false}
            bounded={bounded}
            viewportRef={viewportRef}
            viewportLabel={bounded || hasColumnLayouts ? t("common.entityView.records", { defaultValue: "Records" }) : undefined}
            className={fixedTracks ? "table-fixed" : undefined}
            style={fixedTracks ? { width: `${tableWidth}rem` } : undefined}
          >
            {fixedTracks ? (
              <colgroup>
                {showSelectColumn && <col style={{ width: `${SELECTION_COLUMN_REM}rem` }} />}
                {columns.map((col, index) => <col key={col.key} style={{ width: `${trackWidths[index]}rem` }} />)}
                {rowActionColumnCount > 0 && <col style={{ width: `${actionColumnRem}rem` }} />}
              </colgroup>
            ) : null}
            <TableHeader className="bg-muted/25">
              <TableRow>
                {showSelectColumn && (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={i18n.t("ui.entityViews.entityTable.selectAllRowsOnThisPage")}
                      data-testid="entity-select-all"
                      checked={table.getIsAllPageRowsSelected()}
                      indeterminate={table.getIsSomePageRowsSelected()}
                      disabled={pageRows.length === 0}
                      onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
                    />
                  </TableHead>
                )}
                {columns.map((col) => {
                  const heading = col.shortLabel ?? col.label
                  const label = fixedTracks ? (
                    <span className="block min-w-0 truncate" title={col.label}>{heading}</span>
                  ) : heading

                  const helpConfig =
                    typeof col.help === "string"
                      ? { title: col.label, description: col.help }
                      : col.help
                        ? { title: col.help.title || col.label, ...col.help }
                        : null

                  const effectiveAlign = resolveColumnAlign(col)
                  const sortButton = col.sortable ? (
                    <TableSortButton
                      aria-label={col.shortLabel ? col.label : undefined}
                      className={cn(
                        "min-h-10",
                        effectiveAlign === "right" && "justify-end text-right",
                        effectiveAlign === "center" && "justify-center text-center",
                        helpConfig && "pr-1",
                      )}
                      onClick={() => handleSort(col.key, col.sortable)}
                    >
                      {label}
                      {getSortIcon(col.key, col.sortable)}
                    </TableSortButton>
                  ) : null

                  return (
                    <TableHead
                      key={col.key}
                      aria-label={col.shortLabel ? col.label : undefined}
                      aria-sort={col.sortable
                        ? sortedBy?.id === col.key
                          ? sortedBy.desc ? "descending" : "ascending"
                          : "none"
                        : undefined}
                      className={cn(
                        !fixedTracks && col.width,
                        effectiveAlign === "right" && "text-right",
                        effectiveAlign === "center" && "text-center",
                        col.sortable && "select-none p-0",
                      )}
                    >
                      <div
                        className={cn(
                          "flex w-full min-w-0 items-center",
                          effectiveAlign === "right" && "justify-end",
                          effectiveAlign === "center" && "justify-center",
                        )}
                      >
                        {col.shortLabel && sortButton ? (
                          <Tooltip>
                            <TooltipTrigger asChild>{sortButton}</TooltipTrigger>
                            <TooltipContent role="tooltip">{col.label}</TooltipContent>
                          </Tooltip>
                        ) : sortButton ?? label}
                        {helpConfig && (
                          <ExplainPopover
                            title={helpConfig.title}
                            description={helpConfig.description}
                            formula={helpConfig.formula}
                            className="mx-1 pointer-coarse:size-11"
                          />
                        )}
                      </div>
                    </TableHead>
                  )
                })}
                {rowActionColumnCount > 0 && (
                  <TableHead className={hasQuickRowAction ? "w-auto" : "w-10"}>
                    <span className="sr-only">{i18n.t("ui.entityViews.entityTable.rowActions")}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: LOADING_ROW_COUNT }, (_, rowIndex) => (
                  <TableRow key={`loading-${rowIndex}`}>
                    {showSelectColumn && (
                      <TableCell className="w-10">
                        <Skeleton className="h-4 w-4" />
                      </TableCell>
                    )}
                    {columns.map((col) => (
                      <TableCell key={col.key} className={!fixedTracks ? col.width : undefined}>
                        <Skeleton className="my-0.5 h-4 w-full max-w-32" />
                      </TableCell>
                    ))}
                    {rowActionColumnCount > 0 && <TableCell className="w-10" />}
                  </TableRow>
                ))
              ) : sorted.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={Math.max(columns.length + selectColumnCount + rowActionColumnCount, 1)} className="p-0">
                    {emptyKind === "no-results" ? (
                      <EmptyStateCard
                        data-testid="entity-empty-no-results"
                        icon={<SearchX />}
                        title={t("common.entityView.noResults.title", { defaultValue: "No matching records" })}
                        description={t("common.entityView.noResults.description", {
                          defaultValue: "Try a different search or clear the filters.",
                        })}
                        primaryAction={{
                          label: t("common.entityView.noResults.clear", { defaultValue: "Clear filters" }),
                          onClick: clearAllFilters,
                          testId: "entity-empty-clear-filters",
                        }}
                      />
                    ) : (
                      <EmptyStateCard
                        data-testid="entity-empty-first-time"
                        icon={config.emptyState?.icon ?? <Inbox />}
                        title={config.emptyState?.title ?? config.emptyMessage ?? t("common.entityView.firstTime.title", { defaultValue: "No records yet" })}
                        description={config.emptyState?.description}
                        primaryAction={ctaFromAction(emptyCtas.primary, "entity-empty-cta")}
                        secondaryAction={ctaFromAction(emptyCtas.secondary, "entity-empty-secondary-cta")}
                        assistantAction={
                          resolvedEmptyAssistantAction && !emptyCtas.readOnly
                            ? {
                                label:
                                  resolvedEmptyAssistantAction.label ??
                                  t("common.entityView.firstTime.assistantDraft", {
                                    defaultValue: "Or let the assistant draft one",
                                  }),
                                onClick: resolvedEmptyAssistantAction.onClick,
                                testId: "entity-empty-assistant-cta",
                              }
                            : undefined
                        }
                        hint={config.emptyState?.relatedLink ? (
                          <>
                            {config.emptyState.learnHint}
                            <span className="block">
                              {config.emptyState.relatedLink.description}{" "}
                              <Link href={config.emptyState.relatedLink.href} className="font-medium text-primary underline underline-offset-4">
                                {config.emptyState.relatedLink.label}
                              </Link>
                            </span>
                          </>
                        ) : config.emptyState?.learnHint}
                        readOnlyMessage={
                          emptyCtas.readOnly
                            ? (config.emptyState?.readOnlyMessage ??
                              t("common.entityView.firstTime.readOnly", {
                                defaultValue: "You have read-only access. Ask an administrator to add the first record.",
                              }))
                            : undefined
                        }
                      />
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                renderGroups.flatMap((group) => [
                  view.groupBy ? (
                    <TableRow key={`group-${group.value}`} className="bg-muted/40 hover:bg-muted/40" data-testid="entity-group-row">
                      <TableCell colSpan={selectColumnCount + 1} className="py-2 text-sm font-medium whitespace-normal [overflow-wrap:anywhere]">
                        {groupLabel(group.value)}
                        <span className="ml-2 font-normal text-muted-foreground">
                          {groupCounts?.get(group.value) ?? group.rows.length}
                          {group.value === continuedGroup ? i18n.t("ui.entityViews.entityTable.continued") : ""}
                        </span>
                      </TableCell>
                      {columns.slice(1).map((col) => {
                        const sum = groupSums?.get(col.key)?.get(group.value)
                        const effectiveAlign = resolveColumnAlign(col)
                        return (
                          <TableCell
                            key={col.key}
                            className={cn(
                              "py-2 text-sm font-medium tabular-nums",
                              !fixedTracks && col.width,
                              fixedTracks && "whitespace-normal [overflow-wrap:anywhere]",
                              effectiveAlign === "right" && "text-right",
                              effectiveAlign === "center" && "text-center",
                            )}
                            data-testid={sum === undefined ? undefined : `entity-group-sum-${col.key}`}
                          >
                            {sum === undefined ? null : sum.currency === null ? (
                              <span
                                className="text-muted-foreground"
                                title={t("common.entityView.mixedCurrencies", {
                                  defaultValue: "This group mixes currencies, so no single total is shown.",
                                })}
                              >
                                —
                              </span>
                            ) : (
                              formatEntityFieldValue(
                                sum.total,
                                col.type,
                                undefined,
                                undefined,
                                currencyFormat.codeFor(sum.currency) ??
                                  currencyFormat.defaultCode,
                                currencyFormat.locale,
                              )
                            )}
                          </TableCell>
                        )
                      })}
                      {rowActionColumnCount > 0 && <TableCell />}
                    </TableRow>
                  ) : null,
                  ...group.rows.map((tableRow) => {
                  const row = tableRow.original
                  const key = tableRow.id
                  const isSelected = tableRow.getIsSelected()
                  const isAiFocused =
                    aiFocusRowKey != null && aiFocusRowKey !== "" && key === aiFocusRowKey
                  const quickRowAction = rowActionColumnCount > 0
                    ? rowActions.find(
                        (action) =>
                          action.quickAction === true &&
                          !action.destructive &&
                          action.isApplicable?.(row) !== false,
                      )
                    : undefined
                  return (
                    <TableRow
                      key={key}
                      data-testid={`entity-row-${key}`}
                      data-record-return-id={key}
                      data-ai-focus={isAiFocused ? "true" : undefined}
                      onClick={rowsAreInteractive ? () => activateRow(tableRow) : undefined}
                      onKeyDown={(event) => {
                        if (!rowsAreInteractive) return
                        // Keys pressed on a control inside the row (the checkbox, a link) are that
                        // control's own.
                        if (event.target !== event.currentTarget) return
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault()
                          publishRecordList(event)
                          activateRow(tableRow)
                        }
                      }}
                      tabIndex={rowsAreInteractive ? 0 : undefined}
                      aria-selected={selectionToggleOnRowClick ? isSelected : undefined}
                      data-state={isSelected ? "selected" : undefined}
                      className={cn(
                        "group/row",
                        rowsAreInteractive &&
                          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/20",
                        isAiFocused && "bg-primary/10 ring-1 ring-inset ring-primary/40",
                        isSelected && !isAiFocused && "bg-muted/50",
                      )}
                    >
                      {showSelectColumn && (
                        <TableCell className="w-10" onClick={(event) => event.stopPropagation()}>
                          <Checkbox
                            aria-label={i18n.t("ui.entityViews.entityTable.selectRow")}
                            data-testid={`entity-select-row-${key}`}
                            checked={isSelected}
                            onCheckedChange={(checked) => tableRow.toggleSelected(checked === true)}
                          />
                        </TableCell>
                      )}
                      {columns.map((col) => {
                        const value = getRowField(row, col.key)
                        const effectiveAlign = resolveColumnAlign(col)
                        return (
                          <TableCell
                            key={col.key}
                            className={cn(
                              !fixedTracks && col.width,
                              (col.layout?.wrap !== "nowrap" && (fixedTracks || col.layout?.wrap)) &&
                                "whitespace-normal [overflow-wrap:anywhere] [&_[data-slot=badge]]:h-auto [&_[data-slot=badge]]:max-w-full [&_[data-slot=badge]]:whitespace-normal",
                              (effectiveAlign === "right" || col.type === "currency" || col.type === "number") && "tabular-nums",
                              effectiveAlign === "right" && "text-right",
                              effectiveAlign === "center" && "text-center",
                            )}
                          >
                            {(() => {
                              const lines = typeof col.layout?.wrap === "number" ? col.layout.wrap : undefined
                              const markdown = col.type === "markdown" && lines ? unwrapEntityValue(value) : undefined
                              const content = col.render
                                ? col.render(value, row)
                                : typeof markdown === "string" && markdown
                                  ? markdownToPlainText(markdown)
                                : formatEntityFieldValue(
                                    value,
                                    col.type,
                                    col.badgeVariants,
                                    col.badgeLabels,
                                    col.type === "currency"
                                      ? currencyFormat.codeFor(getRowField(row, col.currencyKey ?? currencyFormat.rowCurrencyKey ?? "")) ??
                                        currencyFormat.defaultCode
                                      : undefined,
                                    currencyFormat.locale,
                                  )
                              const link = lines ? asEntityCellTextLink(content) : undefined
                              const text = link ? link.props.children : content
                              const preview = typeof text === "string" && lines
                                ? <EntityCellText label={col.label} text={text} lines={lines} editable={Boolean(col.inlineEdit)} link={link} />
                                : content
                              return col.inlineEdit ? (
                                <InlineEditCell
                                  edit={col.inlineEdit}
                                  row={row}
                                  columnKey={col.key}
                                  label={col.label}
                                  value={value}
                                >
                                  {preview}
                                </InlineEditCell>
                              ) : preview
                            })()}
                          </TableCell>
                        )
                      })}
                      {rowActionColumnCount > 0 && (
                        <TableCell
                          className={cn(hasQuickRowAction ? "w-auto whitespace-nowrap text-right" : "w-10 text-right")}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1">
                            {quickRowAction && (() => {
                              const QuickIcon = quickRowAction.icon
                              const quickPending = pendingActionIds.has(`row:${key}:${quickRowAction.id}`)
                              return (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={quickPending}
                                  aria-busy={quickPending || undefined}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    runRowAction(quickRowAction, row, key)
                                  }}
                                  className="h-7 px-2 text-xs opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                                  data-slot="row-quick-action"
                                  data-testid={`entity-row-quick-action-${quickRowAction.id}-${key}`}
                                >
                                  {quickPending ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                  ) : QuickIcon ? (
                                    <QuickIcon className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : null}
                                  <span>{quickRowAction.label}</span>
                                </Button>
                              )
                            })()}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 pointer-coarse:size-11"
                                  aria-label={i18n.t("ui.entityViews.entityTable.rowActions")}
                                  data-testid={`entity-row-actions-${key}`}
                                >
                                  <MoreHorizontal className="h-4 w-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" collisionPadding={8} className="max-w-[min(20rem,var(--available-width))]">
                                {rowActions.map((action) => {
                                  const Icon = action.icon
                                  return (
                                    <DropdownMenuItem
                                      key={action.id}
                                      className="pointer-coarse:min-h-11"
                                      variant={action.destructive ? "destructive" : undefined}
                                      disabled={
                                        action.isApplicable?.(row) === false ||
                                        pendingActionIds.has(`row:${key}:${action.id}`)
                                      }
                                      onClick={() => runRowAction(action, row, key)}
                                      data-testid={`entity-row-action-${action.id}-${key}`}
                                    >
                                      {Icon ? <Icon className="h-4 w-4" /> : null}
                                      <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{action.label}</span>
                                    </DropdownMenuItem>
                                  )
                                })}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                  }),
                ])
              )}
            </TableBody>
          </Table>
        </div>

        {selectedRows.length > 0 && selectionActions.length > 0 && (
          <div
            role="region"
            aria-label={t("common.entityView.bulkActions", { defaultValue: "Bulk actions" })}
            className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg bg-foreground px-3 py-2 text-background shadow-lg ring-1 ring-border/20"
            data-testid="entity-selection-actions"
          >
            <span className="mr-1 text-xs font-medium tabular-nums text-background">
              {selectedRows.length} {i18n.t("ui.entityViews.entityTable.selected")}
            </span>
            <span className="h-4 w-px bg-background/20" aria-hidden="true" />
            {selectionActions.map((action) => renderActionButton(action, true))}
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-background/80 hover:bg-background/15 hover:text-background"
              onClick={clearSelection}
              data-testid="entity-selection-clear"
            >
              {i18n.t("ui.entityViews.entityTable.clearSelection")}
            </Button>
          </div>
        )}

        {!isLoading && sorted.length > ENTITY_TABLE_PAGE_SIZES[0] ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span id="entity-rows-per-page-label">{i18n.t("ui.entityViews.entityTable.rowsPerPage")}</span>
              <Select
                value={String(pageSize)}
                onValueChange={(val) => {
                  setPageSize(Number(val))
                  setPage(1)
                }}
              >
                <SelectTrigger
                  className="h-8 w-20"
                  aria-labelledby="entity-rows-per-page-label"
                  data-testid="entity-rows-per-page"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ENTITY_TABLE_PAGE_SIZES.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <TablePager
              currentPage={currentPage}
              totalPages={totalPages}
              setPage={setPage}
              total={sorted.length}
              pageSize={pageSize}
              showRange={false}
            />
          </div>
        ) : null}

        {!isLoading && sorted.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("common.entityView.loadedRecordCount", {
              defaultValue: "{{shown}} of {{total}} loaded records",
              shown: sorted.length > pageSize
                ? `${(currentPage - 1) * pageSize + 1}-${Math.min(currentPage * pageSize, sorted.length)}`
                : sorted.length,
              total: sorted.length > pageSize ? sorted.length : data.length,
            })}
            {selectedCount > 0 && i18n.t("ui.entityViews.entityTable.valueSelected", { value1: selectedCount })}
          </p>
        )}
      </div>
      <AlertDialog open={pendingConfirm != null} onOpenChange={(open) => !open && setPendingConfirm(null)}>
        <AlertDialogContent data-testid="entity-action-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingConfirm?.confirm.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {typeof pendingConfirm?.confirm.description === "function"
                ? pendingConfirm.confirm.description(pendingConfirm.rows)
                : pendingConfirm?.confirm.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{pendingConfirm?.confirm.cancelLabel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingConfirm?.run()}>
              {pendingConfirm?.confirm.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}
