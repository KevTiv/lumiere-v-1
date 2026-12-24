"use client"

import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react"
import { useTableDensity } from "../hooks/use-table-density"
import { ListViewBoundary, useListViews } from "../lib/list-view-sync"
import { useWorkspaceView } from "../lib/power-view"
import { useWorkspaceProfile } from "../lib/workspace-profile-context"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "../lib/utils"
import { useRBAC } from "../lib/rbac-context"
import { useCurrencyFormat } from "../lib/currency-context"
import { BOUNDED_TABLE_ROW_COUNT, Table } from "../components/table"
import { decideListEmptyState, resolveEmptyCtas } from "../lib/list-empty-state"
import { listScroller, useListReturn } from "./use-list-return"
import { listSorting } from "../lib/workspace-position"
import { commitRecordListFor, readListAnchor, rememberRecordList } from "../lib/record-list-context"
import { TooltipProvider } from "../components/tooltip"
import { getRowField } from "../lib/entity-row-utils"
import { useEntityTableExport } from "./use-entity-table-export"
import { rowFilterValue } from "../lib/entity-table-engine"
import { useEntityTable } from "./use-entity-table"
import { countRowsBy, groupRowsBy, sumRowsByCurrency } from "../lib/entity-table-view"
import { ACTION_COLUMN_REM, allocateEntityColumnWidths, SELECTION_COLUMN_REM } from "./entity-table-layout"
import {
  ENTITY_TABLE_PAGE_SIZES,
  PAGE_SIZE,
  allFilterLabel,
  type EntityTableProps,
} from "./entity-table/types"
import {
  useEntityTableActions,
  useEntityTablePersistence,
} from "./entity-table/use-entity-table-persistence"
import { EntityTableToolbar } from "./entity-table/entity-table-toolbar"
import { EntityTableHeader } from "./entity-table/entity-table-header"
import { EntityTableBody, EntityTableEmptyState } from "./entity-table/entity-table-body"
import { EntityTableConfirmDialog, EntityTableFooter } from "./entity-table/entity-table-footer"

export { ENTITY_TABLE_PAGE_SIZES, allFilterLabel }
export type { EntityTableProps }

export function EntityTable(props: EntityTableProps) {
  return (
    <ListViewBoundary listId={props.listId}>
      <EntityTableContent {...props} />
    </ListViewBoundary>
  )
}

function EntityTableContent({
  config: baseConfig,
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
  framed = true,
}: EntityTableProps) {
  const { power, listScope } = useWorkspaceView()
  const synced = useListViews()
  const legacyKey = listScope && densityKey && !baseConfig.listViewKey ? `${listScope}:${densityKey}` : null
  const listViewKey = synced?.key ?? legacyKey
  const config = useMemo(
    () => listViewKey ? { ...baseConfig, listViewKey } : baseConfig,
    [baseConfig, listViewKey],
  )
  const { t } = useTranslation()
  const currencyFormat = useCurrencyFormat()
  const { checkPermission } = useRBAC()
  const [anchor] = useState(() => listLocation ? readListAnchor(listLocation) : undefined)
  const [search, setSearch] = useState(config.searchable ? anchor?.search ?? (Object.keys(initialFilters ?? {}).length ? "" : synced?.initial?.search ?? "") : "")
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [pageSize, setPageSize] = useState<number>(() =>
    ENTITY_TABLE_PAGE_SIZES.find((size) => size === anchor?.pageSize) ?? PAGE_SIZE,
  )

  const {
    persistedFilters,
    setPersistedFilters,
    loadedListViewKey,
    savedFilters,
    setSavedFilters,
    newFilterName,
    setNewFilterName,
    filters,
    permittedColumns,
    permittedColumnKeys,
    groupableFilters,
    view,
    setView,
    loadedViewKey,
    columns,
    actions,
    rowActions,
  } = useEntityTablePersistence({
    config,
    initialFilters,
    checkPermission,
    searchInputRef,
    defaultList: synced?.initial,
    // Legacy workspace storage was scoped to the signed-in user and company.
    // Earlier unscoped module keys may belong to another person on this device.
    legacyKey: synced ? legacyKey : undefined,
  })

  const rowKey = config.rowKey ?? "id"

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
      ? "None"
      : (groupFilter?.options?.find((option) => String(option.value) === value)?.label ?? value)

  const {
    pendingActionIds,
    pendingConfirm,
    setPendingConfirm,
    runAction,
    runRowAction,
    selectionActions,
    toolbarActions,
    toolbarGroups,
  } = useEntityTableActions(actions, selectedRows, checkPermission)

  const hasActions = actions.length > 0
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
  const trackWidths = useMemo(
    () => (fixedTracks ? allocateEntityColumnWidths(columns, viewportRem == null ? undefined : viewportRem - controlsRem) : []),
    [columns, controlsRem, fixedTracks, viewportRem],
  )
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

  // Opening a record from this list (a name link, or a row whose sheet has an Open button) files
  // the keys now shown, in order, so the record page's previous / next follow this list.
  const publishRecordList = (event: Pick<MouseEvent<HTMLElement>, "target">) => {
    try {
      const target = event.target as Element
      const rowId = target.closest<HTMLElement>("[data-record-return-id]")?.dataset.recordReturnId
      if (!rowId) return
      const ids = sorted.map((row) => String(row[rowKey] ?? ""))
      const link = target.closest("a[href]")
      const tableEl = viewportRef.current
      rememberRecordList(ids, undefined, listLocation ? {
        owner: listLocation.owner, route: listLocation.route, search, pageSize, rowId, focus: link ? "link" : "row",
        scrollTop: listScroller(tableEl)?.scrollTop ?? 0,
        scrollLeft: tableEl?.scrollLeft ?? 0,
        tableScrollTop: tableEl?.scrollTop ?? 0,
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
  const financeProfile = useWorkspaceProfile() === "finance-alpha" || power || Boolean(synced)
  const [density, setDensity, densityOverride] = useTableDensity(financeProfile ? (config.listViewKey ?? densityKey) : undefined)
  const canExport = (allowExport ?? config.allowExport ?? false) && columns.some((col) => !col.sensitive)
  const hasViewSettings = financeProfile || Boolean(config.listViewKey && ((config.filters?.length ?? 0) > 0 || config.searchable)) || groupableFilters.length > 0 || permittedColumns.length > 1
  const canClearFilters = Boolean(search.trim()) || Object.entries(persistedFilters).some(([key, value]) => value && value !== "__all__" && !Object.hasOwn(initialFilters ?? {}, key)) || Boolean(onInitialFilterClear && Object.keys(initialFilters ?? {}).length > 0) || Boolean(externalFilter?.active && externalFilter.onClear)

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

        <EntityTableToolbar
          config={config}
          data={data}
          sortedLength={sorted.length}
          search={search}
          setSearch={setSearch}
          searchInputRef={searchInputRef}
          filters={filters}
          initialFilters={initialFilters}
          onInitialFilterClear={onInitialFilterClear}
          setPersistedFilters={setPersistedFilters}
          savedFilters={savedFilters}
          setSavedFilters={setSavedFilters}
          newFilterName={newFilterName}
          setNewFilterName={setNewFilterName}
          view={view}
          setView={setView}
          permittedColumns={permittedColumns}
          permittedColumnKeys={permittedColumnKeys}
          groupableFilters={groupableFilters}
          hasActions={hasActions}
          toolbarActions={toolbarActions}
          toolbarGroups={toolbarGroups}
          selectedRows={selectedRows}
          pendingActionIds={pendingActionIds}
          runAction={runAction}
          canExport={canExport}
          exportCsv={exportCsv}
          canClearFilters={canClearFilters}
          clearAllFilters={clearAllFilters}
          hasViewSettings={hasViewSettings}
          financeProfile={financeProfile}
          densityOverride={densityOverride}
          setDensity={setDensity}
        />

        <div
          className={cn(
            "overflow-hidden",
            framed
              ? "rounded-(--panel-radius) border border-border bg-card"
              : "border-t border-divider",
          )}
        >
          {emptyKind !== "none" ? (
            <EntityTableEmptyState
              config={config}
              emptyKind={emptyKind}
              emptyCtas={emptyCtas}
              resolvedEmptyAssistantAction={resolvedEmptyAssistantAction}
              actions={actions}
              runAction={runAction}
              clearAllFilters={clearAllFilters}
              pendingActionIds={pendingActionIds}
            />
          ) : (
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
              <EntityTableHeader
                columns={columns}
                fixedTracks={fixedTracks}
                showSelectColumn={showSelectColumn}
                isAllPageRowsSelected={table.getIsAllPageRowsSelected()}
                isSomePageRowsSelected={table.getIsSomePageRowsSelected()}
                hasPageRows={pageRows.length > 0}
                onToggleAllPageRowsSelected={(checked) => table.toggleAllPageRowsSelected(checked)}
                sortedBy={sortedBy}
                onSort={handleSort}
                rowActionColumnCount={rowActionColumnCount}
                hasQuickRowAction={hasQuickRowAction}
              />
              <EntityTableBody
                columns={columns}
                fixedTracks={fixedTracks}
                isLoading={isLoading}
                rowActions={rowActions}
                pendingActionIds={pendingActionIds}
                runRowAction={runRowAction}
                showSelectColumn={showSelectColumn}
                selectColumnCount={selectColumnCount}
                rowActionColumnCount={rowActionColumnCount}
                hasQuickRowAction={hasQuickRowAction}
                rowsAreInteractive={rowsAreInteractive}
                selectionToggleOnRowClick={selectionToggleOnRowClick}
                aiFocusRowKey={aiFocusRowKey}
                groupBy={view.groupBy}
                renderGroups={renderGroups}
                groupLabel={groupLabel}
                groupCounts={groupCounts}
                groupSums={groupSums}
                continuedGroup={continuedGroup}
                currencyFormat={currencyFormat}
                activateRow={activateRow}
                publishRecordList={publishRecordList}
              />
            </Table>
          )}
        </div>

        <EntityTableFooter
          isLoading={isLoading}
          dataLength={data.length}
          sortedLength={sorted.length}
          selectedRows={selectedRows}
          selectedCount={selectedCount}
          selectionActions={selectionActions}
          pendingActionIds={pendingActionIds}
          runAction={runAction}
          clearSelection={clearSelection}
          pageSize={pageSize}
          setPageSize={setPageSize}
          currentPage={currentPage}
          totalPages={totalPages}
          setPage={setPage}
        />
      </div>
      <EntityTableConfirmDialog
        pendingConfirm={pendingConfirm}
        onClose={() => setPendingConfirm(null)}
      />
    </TooltipProvider>
  )
}
