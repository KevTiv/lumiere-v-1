"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import type { ListLocation } from "../lib/workspace-position"
import type { TFunction } from "i18next"
import { useTranslation } from "@lumiere/i18n"
import { BarChart3, LayoutGrid, List } from "lucide-react"
import type {
  EntityDetailConfig,
  EntityPermissioned,
  EntityPivotConfig,
  EntityTableBoardViewConfig,
  EntityTableConfig,
  EntityViewConfig,
} from "../lib/entity-view-types"
import { filterEntitySurface } from "../lib/entity-view-types"
import type { KanbanColumnDef, KanbanMoveHandler } from "../lib/kanban-board-types"
import { useRBAC } from "../lib/rbac-context"
import { cn } from "../lib/utils"
import { EntityTable } from "./entity-table"
import { EntityDetail } from "./entity-detail"
import { EntityBoardView } from "./entity-board"
import { EntityPivotView } from "./entity-pivot"
import { ALL_FILTER_VALUE, matchesSearch, prepareSearch, rowFilterValue } from "../lib/entity-table-engine"
import { formatEntityFieldValue, getRowField } from "../lib/entity-row-utils"
import { useCurrencyFormat } from "../lib/currency-context"
import { useEntityLabels } from "../lib/entity-labels-context"
import { resolveAccountingRelationLabel } from "@lumiere/stdb/read-models"

export { EntityLabelsProvider, labelsFromOptions, labelsFromRows, useEntityLabels } from "../lib/entity-labels-context"
import { unwrapEntityValue } from "../lib/entity-row-values"
import { ListViewToggle, type ListViewOption } from "../composed/list-view-toggle"
import { ListToolbar, ListToolbarFields, ListToolbarField, ListToolbarActions } from "../composed/list-toolbar"
import { Input } from "../components/input"
import { Button } from "../components/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"

interface EntityViewProps {
  listLocation?: ListLocation
  config: EntityViewConfig
  data?: Record<string, unknown>[]
  record?: Record<string, unknown>
  useCard?: boolean
  /** Omit repeated heading copy when a module already identifies its embedded list. */
  moduleHeading?: Pick<EntityViewConfig, "title" | "description"> & {
    activeTabLabel?: string
  }
  /** Rendered on the title row, right-aligned (e.g. the tab's create button). */
  headerAction?: ReactNode
  aiFocusRowKey?: string
  onRowClick?: (row: Record<string, unknown>) => void
  className?: string
  boardColumns?: KanbanColumnDef[]
  onBoardMove?: KanbanMoveHandler
  boardFilterItem?: (row: Record<string, unknown>) => boolean
  /** Show skeleton rows in table view while subscription data is loading. */
  isLoading?: boolean
  /** Current URL or parent-owned filters, applied as transient overlays. */
  initialFilters?: Record<string, string>
  onInitialFilterClear?: (key: string) => void
  /** Narrowing applied above the list (a KPI tile), so an empty list reads as "no results". */
  externalFilter?: { active: boolean; onClear?: () => void }
}

export function useEntitySurfaceFilter<T extends EntityPermissioned>(
  items: T[] | undefined,
): T[] {
  const { checkPermission } = useRBAC()
  return useMemo(
    () => filterEntitySurface(items, checkPermission),
    [items, checkPermission],
  )
}

export function useScopedEntityTableConfig(config: EntityTableConfig): EntityTableConfig {
  const columns = useEntitySurfaceFilter(config.columns)
  const actions = useEntitySurfaceFilter(config.actions)
  const currency = useCurrencyFormat()
  const labels = useEntityLabels()
  return useMemo(
    () => ({
      ...config,
      // Currency columns format in their row's currency (named by `currencyKey`, as an ISO code or a
      // currency record id), else the company's, in the user's locale. They are right-aligned, and
      // negatives are tinted so they stand out in a column of figures.
      columns: columns.map((column) => {
        // A related-record column (partnerId, productId, …) shows the record's name when the page
        // supplied names for that field; ids with no known name show as "#id", empty cells as "—".
        const names = labels?.[column.key]
        if (names && !column.render && (!column.type || column.type === "number" || column.type === "text") && !column.inlineEdit) {
          return {
            ...column,
            render: (value: unknown) => {
              const shown = resolveAccountingRelationLabel(value, names)
              return shown === "—" ? <span className="text-muted-foreground">—</span> : shown
            },
          }
        }
        if (column.type !== "currency" || column.render) return column
        const rowCurrencyKey = column.currencyKey ?? currency.rowCurrencyKey
        return {
          ...column,
          align: column.align ?? "right",
          render: (value: unknown, row: Record<string, unknown>) => {
            const content = formatEntityFieldValue(
              value,
              "currency",
              undefined,
              undefined,
              (rowCurrencyKey ? currency.codeFor(getRowField(row, rowCurrencyKey)) : undefined) ??
                currency.defaultCode,
              currency.locale,
            )
            const amount = unwrapEntityValue(value)
            return typeof amount === "number" && amount < 0 ? (
              <span className="text-destructive">{content}</span>
            ) : (
              content
            )
          },
        }
      }),
      actions: actions.length > 0 ? actions : undefined,
    }),
    [config, columns, actions, currency, labels],
  )
}

export function useScopedEntityDetailConfig(config: EntityDetailConfig): EntityDetailConfig {
  const { checkPermission } = useRBAC()
  return useMemo(
    () => ({
      ...config,
      sections: config.sections
        .map((section) => ({
          ...section,
          fields: filterEntitySurface(section.fields, checkPermission),
        }))
        .filter((section) => section.fields.length > 0),
    }),
    [config, checkPermission],
  )
}

export type EntitySurfaceMode = "table" | "board" | "pivot"

const surfaceModeStorageKey = (configId: string) => `lumiere:entity-view-mode:${configId}`
const boardStateStorageKey = (configId: string) => `lumiere:entity-board-state:v1:${configId}`

interface StoredBoardState {
  owner: string
  route: string
  search: string
  filters: Record<string, string>
}

function readStoredBoardState(
  configId: string,
  location: ListLocation | undefined,
): { search: string; filters: Record<string, string> } {
  if (!location || typeof window === "undefined") return { search: "", filters: {} }
  try {
    const raw = window.sessionStorage.getItem(boardStateStorageKey(configId))
    if (!raw) return { search: "", filters: {} }
    const parsed = JSON.parse(raw) as Partial<StoredBoardState> | null
    if (!parsed || typeof parsed !== "object") return { search: "", filters: {} }
    if (parsed.owner !== location.owner) {
      window.sessionStorage.removeItem(boardStateStorageKey(configId))
      return { search: "", filters: {} }
    }
    if (parsed.route !== location.route) return { search: "", filters: {} }
    const search = typeof parsed.search === "string" && parsed.search.length <= 1024 ? parsed.search : ""
    const filters: Record<string, string> = {}
    if (parsed.filters && typeof parsed.filters === "object") {
      for (const [k, v] of Object.entries(parsed.filters)) {
        if (typeof v === "string" && v !== "" && v !== ALL_FILTER_VALUE) filters[k] = v
      }
    }
    return { search, filters }
  } catch {
    return { search: "", filters: {} }
  }
}

function writeStoredBoardState(
  configId: string,
  location: ListLocation | undefined,
  search: string,
  filters: Record<string, string>,
) {
  if (!location || typeof window === "undefined") return
  try {
    const activeFilters = Object.fromEntries(
      Object.entries(filters).filter(([, v]) => v && v !== ALL_FILTER_VALUE),
    )
    if (!search && Object.keys(activeFilters).length === 0) {
      window.sessionStorage.removeItem(boardStateStorageKey(configId))
      return
    }
    const payload: StoredBoardState = {
      owner: location.owner,
      route: location.route,
      search,
      filters: activeFilters,
    }
    window.sessionStorage.setItem(boardStateStorageKey(configId), JSON.stringify(payload))
  } catch {
    /* Session storage may be unavailable. */
  }
}

export interface StoredSurfaceState {
  mode: EntitySurfaceMode
  /** Pivot "columns by" key, when one was chosen. */
  columnKey?: string
}

/**
 * The remembered mode of a list (and its pivot "columns by" key). The entry is the plain mode
 * name, or JSON `{ mode, columnKey }` once a pivot column grouping was chosen.
 */
export function readStoredSurfaceState(
  configId: string,
  allowed: readonly EntitySurfaceMode[] = ["table", "board"],
): StoredSurfaceState | null {
  try {
    const stored = window.localStorage.getItem(surfaceModeStorageKey(configId))
    if (!stored) return null
    let mode: unknown = stored
    let columnKey: unknown
    if (stored.startsWith("{")) {
      const parsed = JSON.parse(stored) as { mode?: unknown; columnKey?: unknown }
      mode = parsed.mode
      columnKey = parsed.columnKey
    }
    const found = allowed.find((candidate) => candidate === mode)
    if (!found) return null
    return typeof columnKey === "string" && columnKey ? { mode: found, columnKey } : { mode: found }
  } catch {
    return null
  }
}

export function readStoredSurfaceMode(
  configId: string,
  allowed: readonly EntitySurfaceMode[] = ["table", "board"],
): EntitySurfaceMode | null {
  return readStoredSurfaceState(configId, allowed)?.mode ?? null
}

export function storeSurfaceMode(configId: string, mode: EntitySurfaceMode, columnKey?: string) {
  try {
    window.localStorage.setItem(
      surfaceModeStorageKey(configId),
      columnKey ? JSON.stringify({ mode, columnKey }) : mode,
    )
  } catch {
    /* storage unavailable: the choice just is not remembered */
  }
}

/** Board columns from the table's group column badge labels (read-only boards). */
function deriveBoardColumns(
  table: EntityTableConfig,
  groupKey: string,
): KanbanColumnDef[] {
  const labels = table.columns.find((column) => column.key === groupKey)?.badgeLabels
  if (!labels) return []
  return Object.entries(labels).map(([id, title]) => ({ id, title: String(title) }))
}

export function EntityViewToggle({
  mode,
  onChange,
  labels,
  showBoard = true,
  showPivot = false,
}: {
  mode: EntitySurfaceMode
  onChange: (mode: EntitySurfaceMode) => void
  labels: NonNullable<EntityTableBoardViewConfig["viewToggleLabels"]>
  showBoard?: boolean
  showPivot?: boolean
}) {
  const options: ListViewOption<EntitySurfaceMode>[] = [
    { value: "table", label: labels.table, icon: List },
    ...(showBoard ? [{ value: "board" as const, label: labels.board, icon: LayoutGrid }] : []),
    ...(showPivot ? [{ value: "pivot" as const, label: labels.pivot ?? "Summary", icon: BarChart3 }] : []),
  ]
  return <ListViewToggle value={mode} onChange={onChange} options={options} label={labels.ariaLabel ?? labels.table} />
}

/**
 * Adds a list / summary toggle in front of a custom list view (accounting invoices and bills).
 * The choice is remembered per list, like the table/board mode of entity views.
 */
export function ListPivotSwitch({
  storageId,
  t,
  rows,
  table,
  pivot,
  children,
}: {
  storageId: string
  t: TFunction
  rows: Record<string, unknown>[]
  table: EntityTableConfig
  pivot: EntityPivotConfig
  children: ReactNode
}) {
  const [mode, setMode] = useState<EntitySurfaceMode>("table")
  const [pivotColumnKey, setPivotColumnKey] = useState("")
  useEffect(() => {
    const stored = readStoredSurfaceState(storageId, ["table", "pivot"])
    if (stored) {
      setMode(stored.mode)
      setPivotColumnKey(stored.columnKey ?? "")
    }
  }, [storageId])
  const change = (next: EntitySurfaceMode) => {
    setMode(next)
    storeSurfaceMode(storageId, next, pivotColumnKey)
  }
  const changePivotColumn = (key: string) => {
    setPivotColumnKey(key)
    storeSurfaceMode(storageId, mode, key)
  }
  return (
    <div className="space-y-2">
      <EntityViewToggle
        mode={mode}
        onChange={change}
        showBoard={false}
        showPivot
        labels={{
          table: t("common.entityView.list", { defaultValue: "List" }),
          board: "",
          pivot: t("common.entityView.pivot", { defaultValue: "Summary" }),
          ariaLabel: t("common.entityView.toggleLabel", { defaultValue: "Switch view" }),
        }}
      />
      {mode === "pivot" ? (
        <EntityPivotView
          rows={rows}
          table={table}
          pivot={pivot}
          initialColumnKey={pivotColumnKey}
          onColumnKeyChange={changePivotColumn}
        />
      ) : (
        children
      )}
    </div>
  )
}

export function EntityView({
  config,
  data = [],
  record = {},
  useCard = true,
  moduleHeading,
  headerAction,
  aiFocusRowKey,
  onRowClick,
  className,
  boardColumns = [],
  onBoardMove,
  boardFilterItem,
  isLoading,
  listLocation,
  initialFilters,
  onInitialFilterClear,
  externalFilter,
}: EntityViewProps) {
  const { t } = useTranslation()
  const hybrid =
    config.view.mode === "table-or-board" ? (config.view as EntityTableBoardViewConfig) : null
  const [surfaceMode, setSurfaceMode] = useState<EntitySurfaceMode>(
    hybrid?.defaultView ?? "table",
  )
  // Restore the per-entity choice after mount (keeps SSR markup stable).
  const pivotConfig = hybrid?.pivot
  useEffect(() => {
    if (!hybrid) return
    const stored = readStoredSurfaceState(
      config.id,
      pivotConfig ? ["table", "board", "pivot"] : ["table", "board"],
    )
    if (stored) {
      setSurfaceMode(stored.mode)
      setPivotColumnKey(stored.columnKey ?? "")
    }
  }, [config.id, hybrid !== null, pivotConfig !== undefined]) // eslint-disable-line react-hooks/exhaustive-deps
  const [pivotColumnKey, setPivotColumnKey] = useState("")
  const changeSurfaceMode = (mode: EntitySurfaceMode) => {
    setSurfaceMode(mode)
    storeSurfaceMode(config.id, mode, pivotColumnKey)
  }
  const changePivotColumn = (key: string) => {
    setPivotColumnKey(key)
    storeSurfaceMode(config.id, surfaceMode, key)
  }
  const [boardSearch, setBoardSearch] = useState(() => readStoredBoardState(config.id, listLocation).search)
  const [boardFilters, setBoardFilters] = useState<Record<string, string>>(
    () => readStoredBoardState(config.id, listLocation).filters,
  )
  const boardLocationOwner = listLocation?.owner
  const boardLocationRoute = listLocation?.route
  useEffect(() => {
    if (!boardLocationOwner || !boardLocationRoute) return
    const restored = readStoredBoardState(config.id, {
      owner: boardLocationOwner,
      route: boardLocationRoute,
      onSort: () => undefined,
    })
    setBoardSearch(restored.search)
    setBoardFilters(restored.filters)
  }, [config.id, boardLocationOwner, boardLocationRoute])
  const updateBoardSearch = (next: string) => {
    setBoardSearch(next)
    writeStoredBoardState(config.id, listLocation, next, boardFilters)
  }
  const updateBoardFilters = (
    updater: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>),
  ) => {
    setBoardFilters((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater
      writeStoredBoardState(config.id, listLocation, boardSearch, next)
      return next
    })
  }

  const plainTableConfig =
    config.view.mode === "table" ? config.view : hybrid ? hybrid.table : null

  const tableConfig = useScopedEntityTableConfig(
    plainTableConfig ?? {
      mode: "table",
      columns: [],
    },
  )

  const content = (() => {
    if (config.view.mode === "detail") {
      return <EntityDetail config={config.view} data={record} />
    }

    if (config.view.mode === "board") {
      if (!boardColumns.length || !onBoardMove) {
        return (
          <p className="text-sm text-muted-foreground">
            Board view requires column definitions and a move handler.
          </p>
        )
      }
      return (
        <EntityBoardView
          config={config.view}
          data={data}
          columns={boardColumns}
          onMove={onBoardMove}
          filterItem={boardFilterItem}
          onCardClick={onRowClick}
        />
      )
    }

    if (hybrid) {
      const boardConfig = { ...hybrid.board, mode: "board" as const }
      const effectiveBoardColumns = boardColumns.length
        ? boardColumns
        : deriveBoardColumns(hybrid.table, hybrid.board.groupKey)
      const searchKeys = tableConfig.searchKeys ?? []
      const boardQuery = prepareSearch(tableConfig.columns, boardSearch.trim())
      const boardFilterDefs = (tableConfig.filters ?? []).filter(
        (filter) => filter.type === "select" && filter.options && filter.options.length > 0,
      )
      // Honor linked single-select values when restoring a saved board layout.
      const linkedKeys = new Set<string>()
      const activeBoardFilters = { ...boardFilters }
      for (const { key, normalizeValue, faceted } of boardFilterDefs) {
        const value = initialFilters?.[key]
        if (faceted || !value || value === ALL_FILTER_VALUE) continue
        linkedKeys.add(key)
        activeBoardFilters[key] = normalizeValue?.(value) ?? value
      }
      const activeKeys = Object.keys(activeBoardFilters).filter(
        (key) => activeBoardFilters[key] && activeBoardFilters[key] !== ALL_FILTER_VALUE,
      )
      const canClearBoard = boardSearch.trim() !== "" || activeKeys.some((key) => !linkedKeys.has(key) || onInitialFilterClear)
      const boardRowFilter = (row: Record<string, unknown>) =>
        (boardFilterItem ? boardFilterItem(row) : true) &&
        matchesSearch(row, searchKeys, boardQuery) &&
        boardFilterDefs.every((filter) => {
          const chosen = activeBoardFilters[filter.key]
          return (
            !chosen ||
            chosen === ALL_FILTER_VALUE ||
            rowFilterValue(row, filter.key).toLowerCase() === chosen.toLowerCase()
          )
        })
      if (surfaceMode === "table") {
        return (
          <EntityTable
            config={tableConfig}
            listId={config.id}
            densityKey={config.id}
            data={data}
            aiFocusRowKey={aiFocusRowKey}
            onRowClick={onRowClick}
            isLoading={isLoading}
            listLocation={listLocation}
            initialFilters={initialFilters}
            onInitialFilterClear={onInitialFilterClear}
            externalFilter={externalFilter}
            framed={!useCard}
          />
        )
      }
      if (surfaceMode === "pivot" && pivotConfig) {
        return (
          <EntityPivotView
            rows={data}
            table={tableConfig}
            pivot={pivotConfig}
            initialColumnKey={pivotColumnKey}
            onColumnKeyChange={changePivotColumn}
          />
        )
      }
      if (!effectiveBoardColumns.length) {
        return (
          <p className="text-sm text-muted-foreground">
            Board view requires column definitions.
          </p>
        )
      }
      return (
        <div className="space-y-2">
          {surfaceMode === "pivot" && pivotConfig ? (
            <EntityPivotView
              rows={data}
              table={tableConfig}
              pivot={pivotConfig}
              initialColumnKey={pivotColumnKey}
              onColumnKeyChange={changePivotColumn}
            />
          ) : effectiveBoardColumns.length ? (
            <div className="space-y-3">
              {!onBoardMove && (searchKeys.length > 0 || boardFilterDefs.length > 0) ? (
                <ListToolbar>
                  <ListToolbarFields
                    activeFilterCount={activeKeys.length}
                    actions={
                      <ListToolbarActions>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!canClearBoard}
                          onClick={() => {
                            setBoardSearch("")
                            setBoardFilters({})
                            writeStoredBoardState(config.id, listLocation, "", {})
                            for (const key of linkedKeys) onInitialFilterClear?.(key)
                          }}
                        >
                          {t("common.entityView.noResults.clear", { defaultValue: "Clear filters" })}
                        </Button>
                      </ListToolbarActions>
                    }
                    search={searchKeys.length > 0 && (
                      <ListToolbarField label={t("common.search", { defaultValue: "Search" })}>
                        <Input
                          type="search"
                          value={boardSearch}
                          onChange={(event) => updateBoardSearch(event.target.value)}
                          placeholder={hybrid.board.searchPlaceholder ?? tableConfig.searchPlaceholder}
                          aria-label={hybrid.board.searchPlaceholder ?? tableConfig.searchPlaceholder ?? "Search"}
                          className="min-w-0 w-full"
                          data-testid="entity-board-search"
                        />
                      </ListToolbarField>
                    )}
                  >
                    {boardFilterDefs.map((filter) => (
                      <ListToolbarField key={filter.key} label={filter.label}>
                      <Select
                        value={activeBoardFilters[filter.key] ?? ALL_FILTER_VALUE}
                        disabled={linkedKeys.has(filter.key) && !onInitialFilterClear}
                        onValueChange={(value) => {
                          if (linkedKeys.has(filter.key)) onInitialFilterClear?.(filter.key)
                          updateBoardFilters((prev) => ({ ...prev, [filter.key]: value }))
                        }}
                      >
                        <SelectTrigger
                          aria-label={filter.label}
                          data-testid={`entity-board-filter-${filter.key}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL_FILTER_VALUE}>{filter.label}</SelectItem>
                          {filter.options!.map((option) => (
                            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      </ListToolbarField>
                    ))}
                  </ListToolbarFields>
                </ListToolbar>
              ) : null}
              <EntityBoardView
                config={boardConfig}
                data={data}
                columns={effectiveBoardColumns}
                onMove={onBoardMove}
                filterItem={onBoardMove ? boardFilterItem : boardRowFilter}
                onCardClick={onRowClick}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Board view requires column definitions.
            </p>
          )}
        </div>
      )
    }

    if (config.view.mode === "table") {
      return (
        <EntityTable
          config={tableConfig}
          listId={config.id}
          densityKey={config.id}
          data={data}
          aiFocusRowKey={aiFocusRowKey}
          onRowClick={onRowClick}
          isLoading={isLoading}
          listLocation={listLocation}
          initialFilters={initialFilters}
          onInitialFilterClear={onInitialFilterClear}
          externalFilter={externalFilter}
          framed={!useCard}
        />
      )
    }

    return null
  })()

  const viewToggle = hybrid?.viewToggleLabels ? (
    <EntityViewToggle
      mode={surfaceMode}
      onChange={changeSurfaceMode}
      labels={hybrid.viewToggleLabels}
      showPivot={pivotConfig !== undefined}
    />
  ) : null

  const headerControls =
    viewToggle || headerAction ? (
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {viewToggle}
        {headerAction}
      </div>
    ) : null

  if (!useCard) {
    const normalizedTitle = config.title.trim().toLowerCase()
    const sameTitle =
      config.title === moduleHeading?.title ||
      (moduleHeading?.activeTabLabel != null &&
        normalizedTitle === moduleHeading.activeTabLabel.trim().toLowerCase())
    const title = sameTitle ? undefined : config.title
    const description =
      config.description != null && config.description === moduleHeading?.description
        ? undefined
        : config.description
    return (
      <div className={cn("space-y-(--section-gap)", className)}>
        {title || description || headerControls ? (
          <div className="flex flex-wrap items-end justify-between gap-2">
            {title || description ? (
              <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                {title && <h2 className="text-base font-semibold leading-6 tracking-tight text-foreground">{title}</h2>}
                {description && <p className="text-sm text-muted-foreground">{description}</p>}
              </div>
            ) : null}
            {headerControls}
          </div>
        ) : null}
        {content}
      </div>
    )
  }

  return (
    <Card className={cn("bg-card border-border", className)}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
        <div className="min-w-0 space-y-1">
          <CardTitle>{config.title}</CardTitle>
          {config.description ? <CardDescription>{config.description}</CardDescription> : null}
        </div>
        {headerControls}
      </CardHeader>
      <CardContent>{content}</CardContent>
    </Card>
  )
}
