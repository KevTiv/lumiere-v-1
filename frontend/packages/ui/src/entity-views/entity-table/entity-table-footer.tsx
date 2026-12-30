"use client"

import { useTranslation } from "@lumiere/i18n"
import type { EntityAction, EntityRow } from "../../lib/entity-view-types"
import { Button } from "../../components/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/alert-dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/select"
import { TablePager } from "../../components/table-pager"
import { EntityActionButton } from "./entity-table-toolbar"
import { ENTITY_TABLE_PAGE_SIZES, type PendingConfirmState } from "./types"

interface EntityTableFooterProps {
  isLoading: boolean
  dataLength: number
  sortedLength: number
  selectedRows: EntityRow[]
  selectedCount: number
  selectionActions: EntityAction[]
  pendingActionIds: ReadonlySet<string>
  runAction: (action: EntityAction) => void
  clearSelection: () => void
  pageSize: number
  setPageSize: (size: number) => void
  currentPage: number
  totalPages: number
  setPage: (page: number) => void
}

export function EntityTableFooter({
  isLoading,
  dataLength,
  sortedLength,
  selectedRows,
  selectedCount,
  selectionActions,
  pendingActionIds,
  runAction,
  clearSelection,
  pageSize,
  setPageSize,
  currentPage,
  totalPages,
  setPage,
}: EntityTableFooterProps) {
  const { t } = useTranslation()

  return (
    <>
      {selectedRows.length > 0 && selectionActions.length > 0 && (
        <div
          role="region"
          aria-label={t("common.entityView.bulkActions", { defaultValue: "Bulk actions" })}
          className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-(--panel-radius) bg-foreground px-3 py-2 text-background shadow-lg ring-1 ring-border/20"
          data-testid="entity-selection-actions"
        >
          <span className="mr-1 text-xs font-medium tabular-nums text-background">
            {selectedRows.length} selected
          </span>
          <span className="h-4 w-px bg-background/20" aria-hidden="true" />
          {selectionActions.map((action) => (
            <EntityActionButton
              key={action.id}
              action={action}
              selectedRows={selectedRows}
              pendingActionIds={pendingActionIds}
              runAction={runAction}
              inDarkBar
            />
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-background/80 hover:bg-background/15 hover:text-background"
            onClick={clearSelection}
            data-testid="entity-selection-clear"
          >
            Clear selection
          </Button>
        </div>
      )}

      {!isLoading && sortedLength > ENTITY_TABLE_PAGE_SIZES[0] ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span id="entity-rows-per-page-label">Rows per page</span>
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
            total={sortedLength}
            pageSize={pageSize}
            showRange={false}
          />
        </div>
      ) : null}

      {!isLoading && sortedLength > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("common.entityView.loadedRecordCount", {
            defaultValue: "{{shown}} of {{total}} visible records",
            shown: sortedLength > pageSize
              ? `${(currentPage - 1) * pageSize + 1}-${Math.min(currentPage * pageSize, sortedLength)}`
              : sortedLength,
            total: sortedLength > pageSize ? sortedLength : dataLength,
          })}
          {selectedCount > 0 && ` · ${selectedCount} selected`}
        </p>
      )}
    </>
  )
}

export function EntityTableConfirmDialog({
  pendingConfirm,
  onClose,
}: {
  pendingConfirm: PendingConfirmState | null
  onClose: () => void
}) {
  return (
    <AlertDialog open={pendingConfirm != null} onOpenChange={(open) => !open && onClose()}>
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
          <AlertDialogAction
            onClick={() => {
              // AlertDialogAction is a plain button: closing also keeps a double click from running twice.
              onClose()
              pendingConfirm?.run()
            }}
          >
            {pendingConfirm?.confirm.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
