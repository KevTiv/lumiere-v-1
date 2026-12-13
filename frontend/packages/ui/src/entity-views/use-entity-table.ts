"use client"

import { useCallback, useMemo, useState } from "react"
import {
  useTable,
  type OnChangeFn,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table"

import type { EntityColumn, EntityRow } from "../lib/entity-view-types"
import { getRowField } from "../lib/entity-row-values"
import {
  ALL_FILTER_VALUE,
  buildEngineColumns,
  entityTableFeatures,
  prepareSearch,
  searchFilterFn,
} from "../lib/entity-table-engine"

export interface UseEntityTableOptions {
  /** The columns the user can see; the engine reads, sorts and filters by their keys. */
  columns: ReadonlyArray<Pick<EntityColumn, "key" | "label" | "searchValues">>
  data: EntityRow[]
  /** Field that identifies a row, for selection and the default newest-first order. */
  rowKey: string
  pageSize: number
  /** Free-text search over these row keys. No keys, no search. */
  searchKeys?: readonly string[]
  search: string
  /** Column filters: row key → required value (case-insensitive). `__all__` and "" mean none. */
  filters: Readonly<Record<string, string>>
  /** Order shown until the user picks a column. Defaults to newest first (descending row key). */
  defaultSorting?: SortingState
  /** Validated return state, applied only when this table owner mounts. */
  initialSorting?: SortingState
  /** Optional route-controlled sort, validated against the visible sortable columns. */
  routeSorting?: { value: SortingState; onChange: (sorting: SortingState) => void }
  /** One-based return page. Other callers retain the first-page default. */
  initialPage?: number
  /**
   * Row key whose values rows are kept together by, ahead of the chosen order, across every page.
   * Groups run in the key's own order.
   */
  groupBy?: string | null
}

const NO_KEYS: readonly string[] = []

function newestFirst(rowKey: string): SortingState {
  return [{ id: rowKey, desc: true }]
}

/**
 * Sorting, filtering, paging and selection for a record table, run by TanStack Table. Search and
 * filters come from the caller (they may be persisted or owned by the URL); sorting, the page and
 * the selection are kept here.
 *
 * With no column chosen, rows run newest first: read projections carry no creation time and
 * auto-increment ids only ever grow, so descending row key is creation order.
 */
export function useEntityTable({
  columns,
  data,
  rowKey,
  pageSize,
  searchKeys = NO_KEYS,
  search,
  filters,
  defaultSorting,
  initialSorting,
  routeSorting,
  initialPage = 1,
  groupBy = null,
}: UseEntityTableOptions) {
  const [localSorting, setUserSorting] = useState<SortingState>(() => {
    const keys = new Set([rowKey, ...columns.map((column) => column.key)])
    return (initialSorting ?? []).filter((sort) => keys.has(sort.id) && typeof sort.desc === "boolean")
  })
  const userSorting = routeSorting?.value ?? localSorting
  const [pageIndex, setPageIndex] = useState(() => Number.isSafeInteger(initialPage) && initialPage > 0 ? initialPage - 1 : 0)
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})

  const activeFilters = useMemo(
    () =>
      Object.entries(filters)
        .filter(([, value]) => value && value !== ALL_FILTER_VALUE)
        .map(([id, value]) => ({ id, value })),
    [filters],
  )

  const fallbackSorting = useMemo(() => defaultSorting ?? newestFirst(rowKey), [defaultSorting, rowKey])

  // The default order's keys and each filter key need a column to read from.
  const engineColumns = useMemo(
    () =>
      buildEngineColumns(columns, [
        rowKey,
        ...fallbackSorting.map((sort) => sort.id),
        ...activeFilters.map((filter) => filter.id),
        ...(groupBy ? [groupBy] : []),
      ]),
    [columns, rowKey, fallbackSorting, activeFilters, groupBy],
  )
  const globalFilterFn = useMemo(() => searchFilterFn(searchKeys), [searchKeys])

  const sorting = useMemo<SortingState>(
    () => (userSorting.length > 0 ? userSorting : fallbackSorting),
    [userSorting, fallbackSorting],
  )
  // Grouping leads the order the table applies; the user's own sort still orders rows within a group.
  const tableSorting = useMemo<SortingState>(
    () => (groupBy ? [{ id: groupBy, desc: false }, ...sorting.filter((sort) => sort.id !== groupBy)] : sorting),
    [groupBy, sorting],
  )
  const pagination = useMemo<PaginationState>(() => ({ pageIndex, pageSize }), [pageIndex, pageSize])
  const globalFilter = useMemo(
    () => (searchKeys.length > 0 ? prepareSearch(columns, search) : ""),
    [columns, search, searchKeys.length],
  )

  // Back to the first page whenever what is shown changes, set while rendering so a page that no
  // longer exists is never drawn.
  const resetKey = JSON.stringify([globalFilter, activeFilters, userSorting, data.length, groupBy])
  const [previousResetKey, setPreviousResetKey] = useState(resetKey)
  const resettingPage = previousResetKey !== resetKey
  if (resettingPage) {
    setPreviousResetKey(resetKey)
    setPageIndex(0)
  }

  const onSortingChange = useCallback<OnChangeFn<SortingState>>((updater) => {
    // The default order is not a user choice: toggling is computed against what is on screen, and
    // only the result is remembered.
    if (routeSorting) {
      routeSorting.onChange(typeof updater === "function" ? updater(sorting) : updater)
      return
    }
    setUserSorting((previous) => {
      const shown = previous.length > 0 ? previous : fallbackSorting
      return typeof updater === "function" ? updater(shown) : updater
    })
  }, [fallbackSorting, routeSorting, sorting])

  const onPaginationChange = useCallback<OnChangeFn<PaginationState>>(
    (updater) => {
      const next =
        typeof updater === "function" ? updater({ pageIndex, pageSize }) : updater
      setPageIndex(next.pageIndex)
    },
    [pageIndex, pageSize],
  )

  const table = useTable({
    features: entityTableFeatures,
    columns: engineColumns,
    data,
    getRowId: (row, index) => String(getRowField(row, rowKey) ?? index),
    state: {
      sorting: tableSorting,
      pagination,
      rowSelection,
      globalFilter,
      columnFilters: activeFilters,
    },
    onSortingChange,
    onPaginationChange,
    onRowSelectionChange: setRowSelection,
    globalFilterFn,
    getColumnCanGlobalFilter: () => true,
    // Every control above is the user's: nothing resets the page behind their back.
    autoResetPageIndex: false,
    // Asc then desc, never back to the default order.
    enableSortingRemoval: false,
  })

  const filteredRows = table.getFilteredRowModel().rows
  const selectedRows = filteredRows.filter((row) => row.getIsSelected()).map((row) => row.original)
  const sortedRows = table.getPrePaginatedRowModel().rows.map((row) => row.original)
  const pageRows = table.getRowModel().rows
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / pageSize))
  // Returned data may have fewer pages than the captured list. Clamp the engine itself,
  // rather than showing a clamped label above an empty out-of-range page.
  if (!resettingPage && pageIndex >= pageCount) setPageIndex(pageCount - 1)
  const currentPage = Math.min(pageIndex, pageCount - 1) + 1

  return {
    table,
    /** Effective order owned by this table, including its default/group order. */
    sorting: tableSorting,
    /** Rows after filtering and sorting, before paging (what an export should contain). */
    sortedRows,
    /** Rows on the current page. */
    pageRows,
    /** Selected rows that pass the current filters. */
    selectedRows,
    selectedCount: Object.values(rowSelection).filter(Boolean).length,
    /** 1-based. */
    currentPage,
    pageCount,
    setPage: (page: number) => setPageIndex(Number.isSafeInteger(page) ? Math.max(0, Math.min(page - 1, pageCount - 1)) : 0),
    /** The column the user sorted by, if they chose one. */
    sortedBy: userSorting[0],
    toggleSort: (key: string) => table.getColumn(key)?.toggleSorting(),
    clearSelection: () => setRowSelection({}),
  }
}
