"use client"

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import { cn } from "../../lib/utils"
import type { EntityColumn } from "../../lib/entity-view-types"
import { TableHead, TableHeader, TableRow, TableSortButton } from "../../components/table"
import { Checkbox } from "../../components/checkbox"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/tooltip"
import { ExplainPopover } from "../../components/contextual-help"
import { resolveColumnAlign } from "./types"

interface EntityTableHeaderProps {
  columns: EntityColumn[]
  fixedTracks: boolean
  showSelectColumn: boolean
  isAllPageRowsSelected: boolean
  isSomePageRowsSelected: boolean
  hasPageRows: boolean
  onToggleAllPageRowsSelected: (checked: boolean) => void
  sortedBy: { id: string; desc: boolean } | undefined
  onSort: (columnKey: string, sortable?: boolean) => void
  rowActionColumnCount: number
  hasQuickRowAction: boolean
}

function SortIcon({
  columnKey,
  sortable,
  sortedBy,
}: {
  columnKey: string
  sortable?: boolean
  sortedBy: { id: string; desc: boolean } | undefined
}) {
  if (!sortable) return null
  if (sortedBy?.id !== columnKey) {
    return <ArrowUpDown className="ml-1 h-3.5 w-3.5 opacity-50" />
  }
  return !sortedBy.desc ? (
    <ArrowUp className="ml-1 h-3.5 w-3.5" />
  ) : (
    <ArrowDown className="ml-1 h-3.5 w-3.5" />
  )
}

export function EntityTableHeader({
  columns,
  fixedTracks,
  showSelectColumn,
  isAllPageRowsSelected,
  isSomePageRowsSelected,
  hasPageRows,
  onToggleAllPageRowsSelected,
  sortedBy,
  onSort,
  rowActionColumnCount,
  hasQuickRowAction,
}: EntityTableHeaderProps) {
  return (
    <TableHeader className="bg-muted/35">
      <TableRow>
        {showSelectColumn && (
          <TableHead className="w-10">
            <Checkbox
              aria-label="Select all rows on this page"
              data-testid="entity-select-all"
              checked={isAllPageRowsSelected}
              indeterminate={isSomePageRowsSelected}
              disabled={!hasPageRows}
              onCheckedChange={(checked) => onToggleAllPageRowsSelected(checked === true)}
            />
          </TableHead>
        )}
        {columns.map((col) => {
          const heading = col.shortLabel ?? col.label
          const label = fixedTracks ? (
            <span className="block min-w-0 overflow-hidden text-ellipsis whitespace-normal leading-4" title={col.label}>{heading}</span>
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
                effectiveAlign === "right" && "justify-end text-right",
                effectiveAlign === "center" && "justify-center text-center",
                helpConfig && "pr-1",
              )}
              onClick={() => onSort(col.key, col.sortable)}
            >
              {label}
              <SortIcon columnKey={col.key} sortable={col.sortable} sortedBy={sortedBy} />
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
            <span className="sr-only">Row actions</span>
          </TableHead>
        )}
      </TableRow>
    </TableHeader>
  )
}
