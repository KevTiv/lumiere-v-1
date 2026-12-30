"use client"

import * as React from "react"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import { cn } from "../lib/utils"
import { Checkbox } from "../components/checkbox"
import { Button } from "../components/button"
import {
  BOUNDED_TABLE_ROW_COUNT,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/table"
import { EntityCellText } from "./entity-cell-text"

export type ErpGridColumnKind =
  | "identity"
  | "description"
  | "money"
  | "date"
  | "status"
  | "quantity"
  | "reference"
  | "flag"
  | "value"

export interface ErpGridColumn<T> {
  id: string
  header: string
  kind?: ErpGridColumnKind
  pin?: "left" | "right"
  sortable?: boolean
  headerClassName?: string
  cellClassName?: string
  /** Plain text value used for clamped text disclosure (`identity` / `description`). */
  textValue?: (row: T) => string
  render: (row: T, index: number) => React.ReactNode
}

export interface ErpGridSort {
  id: string
  desc: boolean
}

export interface ErpDataGridProps<T> {
  rows: readonly T[]
  columns: readonly ErpGridColumn<T>[]
  getRowId: (row: T, index: number) => string
  viewportLabel: string
  "aria-labelledby"?: string
  /** Enables built-in table pagination (defaults to false so callers control paging or virtualization). */
  pagination?: boolean
  bounded?: boolean
  /** Enables lightweight windowing for large datasets (> virtualizeThreshold rows). */
  virtualize?: boolean
  virtualizeThreshold?: number
  estimatedRowHeight?: number
  sort?: ErpGridSort | null
  onSortChange?: (next: ErpGridSort) => void
  selectable?: boolean
  selectedIds?: ReadonlySet<string>
  onSelectionChange?: (next: Set<string>) => void
  /** Row IDs currently undergoing an optimistic mutation. */
  pendingRowIds?: ReadonlySet<string>
  activeRowId?: string | null
  onRowOpen?: (row: T) => void
  /** Optional search input ref focused when pressing `/` inside the grid. */
  searchInputRef?: React.RefObject<HTMLInputElement | null>
  bulkActions?: React.ReactNode
  emptyState?: React.ReactNode
  className?: string
  tableClassName?: string
  "data-testid"?: string
}

function columnHeadClasses(kind: ErpGridColumnKind | undefined, pin: "left" | "right" | undefined) {
  return cn(
    "whitespace-normal break-words",
    kind === "identity" && "min-w-40",
    kind === "description" && "min-w-56",
    kind === "money" && "w-px min-w-28 text-right",
    kind === "quantity" && "w-px min-w-20 text-right",
    kind === "date" && "w-px min-w-28 whitespace-nowrap",
    kind === "status" && "w-px min-w-24",
    kind === "reference" && "w-px min-w-24",
    kind === "flag" && "w-px min-w-16 text-center",
    pin === "left" && "sticky left-0 z-20 bg-muted shadow-[1px_0_0_hsl(var(--border))]",
    pin === "right" && "sticky right-0 z-20 bg-muted shadow-[-1px_0_0_hsl(var(--border))]",
  )
}

function columnCellClasses(kind: ErpGridColumnKind | undefined, pin: "left" | "right" | undefined) {
  return cn(
    "whitespace-normal [overflow-wrap:anywhere]",
    kind === "identity" && "min-w-40",
    kind === "description" && "min-w-56",
    kind === "money" && "w-px whitespace-nowrap text-right tabular-nums",
    kind === "quantity" && "w-px whitespace-nowrap text-right tabular-nums",
    kind === "date" && "w-px whitespace-nowrap tabular-nums",
    kind === "status" && "w-px whitespace-nowrap",
    kind === "reference" && "w-px whitespace-nowrap font-mono text-xs",
    kind === "flag" && "w-px text-center",
    pin === "left" && "sticky left-0 z-10 bg-card group-hover/row:bg-muted group-data-[grid-active-row=true]/row:bg-muted group-data-[state=selected]/row:bg-accent shadow-[1px_0_0_hsl(var(--border))]",
    pin === "right" && "sticky right-0 z-10 bg-card group-hover/row:bg-muted group-data-[grid-active-row=true]/row:bg-muted group-data-[state=selected]/row:bg-accent shadow-[-1px_0_0_hsl(var(--border))]",
  )
}

export function ErpDataGrid<T>({
  rows,
  columns,
  getRowId,
  viewportLabel,
  "aria-labelledby": labelledBy,
  pagination = false,
  bounded,
  virtualize = false,
  virtualizeThreshold = 100,
  estimatedRowHeight = 44,
  sort,
  onSortChange,
  selectable = false,
  selectedIds,
  onSelectionChange,
  pendingRowIds,
  activeRowId,
  onRowOpen,
  searchInputRef,
  bulkActions,
  emptyState,
  className,
  tableClassName,
  "data-testid": testId,
}: ErpDataGridProps<T>) {
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const [focusedIndex, setFocusedIndex] = React.useState<number>(-1)
  const [scrollTop, setScrollTop] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(520)

  const shouldVirtualize = virtualize && !pagination && rows.length > virtualizeThreshold
  const isBounded = bounded ?? (shouldVirtualize || rows.length >= BOUNDED_TABLE_ROW_COUNT)

  React.useEffect(() => {
    if (!shouldVirtualize) return
    const node = viewportRef.current
    if (!node) return
    const onScroll = () => setScrollTop(node.scrollTop)
    const updateHeight = () => {
      if (node.clientHeight > 0) setViewportHeight(node.clientHeight)
    }
    updateHeight()
    node.addEventListener("scroll", onScroll, { passive: true })
    return () => node.removeEventListener("scroll", onScroll)
  }, [shouldVirtualize])

  const overscan = 6
  const startIndex = shouldVirtualize
    ? Math.max(0, Math.floor(scrollTop / estimatedRowHeight) - overscan)
    : 0
  const endIndex = shouldVirtualize
    ? Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / estimatedRowHeight) + overscan)
    : rows.length
  const visibleSlice = shouldVirtualize ? rows.slice(startIndex, endIndex) : rows
  const topPad = shouldVirtualize ? startIndex * estimatedRowHeight : 0
  const bottomPad = shouldVirtualize ? Math.max(0, (rows.length - endIndex) * estimatedRowHeight) : 0

  const allSelected =
    selectable && rows.length > 0 && rows.every((row, idx) => selectedIds?.has(getRowId(row, idx)))
  const someSelected =
    selectable && !allSelected && rows.some((row, idx) => selectedIds?.has(getRowId(row, idx)))

  const toggleAll = () => {
    if (!onSelectionChange) return
    if (allSelected) {
      onSelectionChange(new Set())
    } else {
      onSelectionChange(new Set(rows.map((row, idx) => getRowId(row, idx))))
    }
  }

  const toggleRow = (id: string) => {
    if (!onSelectionChange) return
    const next = new Set(selectedIds ?? [])
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onSelectionChange(next)
  }

  const handleKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    const target = event.target as HTMLElement | null
    if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return

    if (event.key === "/" && searchInputRef?.current) {
      event.preventDefault()
      searchInputRef.current.focus()
      return
    }
    if (rows.length === 0) return

    if (event.key === "ArrowDown") {
      event.preventDefault()
      setFocusedIndex((prev) => Math.min(rows.length - 1, prev < 0 ? 0 : prev + 1))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setFocusedIndex((prev) => Math.max(0, prev <= 0 ? 0 : prev - 1))
    } else if (event.key === "Enter" && focusedIndex >= 0 && focusedIndex < rows.length && onRowOpen) {
      event.preventDefault()
      onRowOpen(rows[focusedIndex])
    } else if (
      (event.key === "x" || event.key === "X") &&
      selectable &&
      focusedIndex >= 0 &&
      focusedIndex < rows.length
    ) {
      event.preventDefault()
      toggleRow(getRowId(rows[focusedIndex], focusedIndex))
    }
  }

  if (rows.length === 0 && emptyState) {
    return (
      <div className={cn("min-w-0", className)} data-testid={testId}>
        {emptyState}
      </div>
    )
  }

  const totalColSpan = columns.length + (selectable ? 1 : 0)
  const selectedCount = selectedIds?.size ?? 0

  return (
    <div
      className={cn("relative min-w-0 space-y-2", className)}
      onKeyDown={handleKeyDown}
      data-testid={testId}
      data-virtualized={shouldVirtualize ? "true" : undefined}
    >
      {selectable && selectedCount > 0 && bulkActions ? (
        <div
          role="region"
          aria-label="Bulk actions"
          data-testid="erp-grid-bulk-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
        >
          <span className="font-medium tabular-nums">{selectedCount} selected</span>
          <div className="flex flex-wrap items-center gap-2">
            {bulkActions}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onSelectionChange?.(new Set())}
            >
              Clear
            </Button>
          </div>
        </div>
      ) : null}

      <Table
        pagination={pagination}
        bounded={isBounded}
        viewportLabel={viewportLabel}
        aria-labelledby={labelledBy}
        viewportRef={viewportRef}
        className={tableClassName}
      >
        <TableHeader>
          <TableRow>
            {selectable ? (
              <TableHead className="sticky left-0 z-20 w-10 min-w-10 bg-muted">
                <Checkbox
                  aria-label="Select all rows"
                  checked={allSelected}
                  indeterminate={someSelected}
                  onCheckedChange={toggleAll}
                />
              </TableHead>
            ) : null}
            {columns.map((column) => {
              const sorted = sort?.id === column.id
              return (
                <TableHead
                  key={column.id}
                  className={cn(columnHeadClasses(column.kind, column.pin), column.headerClassName)}
                  aria-sort={sorted ? (sort.desc ? "descending" : "ascending") : undefined}
                >
                  {column.sortable && onSortChange ? (
                    <button
                      type="button"
                      className={cn(
                        "inline-flex min-h-8 items-center gap-1 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                        (column.kind === "money" || column.kind === "quantity") && "ml-auto",
                      )}
                      onClick={() =>
                        onSortChange({
                          id: column.id,
                          desc: sorted ? !sort.desc : false,
                        })
                      }
                    >
                      <span>{column.header}</span>
                      {sorted ? (
                        sort.desc ? (
                          <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </TableHead>
              )
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {topPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={totalColSpan} style={{ height: topPad, padding: 0, border: 0 }} />
            </tr>
          ) : null}
          {visibleSlice.map((row, sliceIdx) => {
            const index = startIndex + sliceIdx
            const id = getRowId(row, index)
            const selected = Boolean(selectedIds?.has(id))
            const pending = Boolean(pendingRowIds?.has(id))
            const isFocused = focusedIndex === index || activeRowId === id

            return (
              <TableRow
                key={id}
                data-row-id={id}
                data-state={selected ? "selected" : undefined}
                data-grid-active-row={isFocused ? "true" : undefined}
                data-pending={pending ? "true" : undefined}
                aria-busy={pending || undefined}
                className={cn(
                  "group/row transition-colors",
                  onRowOpen && "cursor-pointer",
                  isFocused && "bg-muted/60 ring-1 ring-inset ring-ring/40",
                  pending && "opacity-60",
                )}
                onClick={() => {
                  setFocusedIndex(index)
                  onRowOpen?.(row)
                }}
              >
                {selectable ? (
                  <TableCell
                    className="sticky left-0 z-10 w-10 min-w-10 bg-card group-hover/row:bg-muted group-data-[grid-active-row=true]/row:bg-muted group-data-[state=selected]/row:bg-accent shadow-[1px_0_0_hsl(var(--border))]"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Checkbox
                      aria-label={`Select row ${id}`}
                      checked={selected}
                      disabled={pending}
                      onCheckedChange={() => toggleRow(id)}
                    />
                  </TableCell>
                ) : null}
                {columns.map((column, colIdx) => {
                  const rawText = column.textValue?.(row)
                  const content =
                    (column.kind === "description" || column.kind === "identity") &&
                    rawText !== undefined ? (
                      <div className={column.kind === "description" ? "max-w-xl" : "max-w-72"}>
                        <EntityCellText label={column.header} text={rawText} lines={2} />
                      </div>
                    ) : (
                      column.render(row, index)
                    )

                  return (
                    <TableCell
                      key={column.id}
                      className={cn(columnCellClasses(column.kind, column.pin), column.cellClassName)}
                    >
                      {pending && colIdx === 0 ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Spinner aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0">{content}</span>
                        </span>
                      ) : (
                        content
                      )}
                    </TableCell>
                  )
                })}
              </TableRow>
            )
          })}
          {bottomPad > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={totalColSpan} style={{ height: bottomPad, padding: 0, border: 0 }} />
            </tr>
          ) : null}
        </TableBody>
      </Table>
    </div>
  )
}
