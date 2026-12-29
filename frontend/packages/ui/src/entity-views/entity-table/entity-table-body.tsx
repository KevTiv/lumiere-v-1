"use client"

import Link from "next/link"
import type { MouseEvent } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ChevronRight, Inbox, MoreHorizontal, SearchX } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import type { Row } from "@tanstack/react-table"
import type { entityTableFeatures } from "../../lib/entity-table-engine"
import { cn } from "../../lib/utils"
import type {
  EntityAction,
  EntityColumn,
  EntityRow,
  EntityRowAction,
  EntityTableConfig,
} from "../../lib/entity-view-types"
import type { CurrencyFormat } from "../../lib/currency-context"
import { TableBody, TableCell, TableRow } from "../../components/table"
import { Button } from "../../components/button"
import { Checkbox } from "../../components/checkbox"
import { Skeleton } from "../../components/skeleton"
import { EmptyStateCard } from "../../components/empty-state-card"
import type { ResolvedEmptyCta, ResolvedEmptyCtas } from "../../lib/list-empty-state"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu"
import { formatEntityFieldValue, getRowField } from "../../lib/entity-row-utils"
import { unwrapEntityValue } from "../../lib/entity-row-values"
import { markdownToPlainText } from "../../lib/markdown"
import { InlineEditCell } from "../inline-edit-cell"
import { asEntityCellTextLink, EntityCellText } from "../entity-cell-text"
import { LOADING_ROW_COUNT, resolveColumnAlign } from "./types"

interface GroupCurrencySum {
  total: number
  currency: string | null
}

interface EntityTableEmptyStateProps {
  config: EntityTableConfig
  emptyKind: "no-results" | "first-time"
  emptyCtas: ResolvedEmptyCtas
  resolvedEmptyAssistantAction?: { label?: string; onClick: () => void }
  actions: EntityAction[]
  pendingActionIds: ReadonlySet<string>
  runAction: (action: EntityAction) => void
  clearAllFilters: () => void
}

export function EntityTableEmptyState({
  config,
  emptyKind,
  emptyCtas,
  resolvedEmptyAssistantAction,
  actions,
  runAction,
  clearAllFilters,
  pendingActionIds,
}: EntityTableEmptyStateProps) {
  const { t } = useTranslation()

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

  return emptyKind === "no-results" ? (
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
  )
}

interface EntityTableBodyProps {
  columns: EntityColumn[]
  fixedTracks: boolean
  isLoading: boolean
  rowActions: EntityRowAction[]
  pendingActionIds: ReadonlySet<string>
  runRowAction: (action: EntityRowAction, row: EntityRow, rowId: string) => void
  showSelectColumn: boolean
  selectColumnCount: number
  rowActionColumnCount: number
  hasQuickRowAction: boolean
  rowsAreInteractive: boolean
  selectionToggleOnRowClick: boolean
  aiFocusRowKey?: string
  groupBy: string | null
  renderGroups: Array<{ value: string; rows: Row<typeof entityTableFeatures, EntityRow>[] }>
  groupLabel: (value: string) => string
  groupCounts: Map<string, number> | null
  groupSums: Map<string, Map<string, GroupCurrencySum>> | null
  continuedGroup: string | null
  currencyFormat: CurrencyFormat
  activateRow: (tableRow: Row<typeof entityTableFeatures, EntityRow>) => void
  publishRecordList: (event: Pick<MouseEvent<HTMLElement>, "target">) => void
}

export function EntityTableBody({
  columns,
  fixedTracks,
  isLoading,
  rowActions,
  pendingActionIds,
  runRowAction,
  showSelectColumn,
  selectColumnCount,
  rowActionColumnCount,
  hasQuickRowAction,
  rowsAreInteractive,
  selectionToggleOnRowClick,
  aiFocusRowKey,
  groupBy,
  renderGroups,
  groupLabel,
  groupCounts,
  groupSums,
  continuedGroup,
  currencyFormat,
  activateRow,
  publishRecordList,
}: EntityTableBodyProps) {
  const { t } = useTranslation()

  return (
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
      ) : (
        renderGroups.flatMap((group) => [
          groupBy ? (
            <TableRow key={`group-${group.value}`} className="bg-muted/40 hover:bg-muted/40" data-testid="entity-group-row">
              <TableCell colSpan={selectColumnCount + 1} className="py-2 text-sm font-medium whitespace-normal [overflow-wrap:anywhere]">
                {groupLabel(group.value)}
                <span className="ml-2 font-normal text-muted-foreground">
                  {groupCounts?.get(group.value) ?? group.rows.length}
                  {group.value === continuedGroup ? " (continued)" : ""}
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
                  isSelected && !isAiFocused && "bg-accent/45",
                )}
              >
                {showSelectColumn && (
                  <TableCell className="w-10" onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      aria-label="Select row"
                      data-testid={`entity-select-row-${key}`}
                      checked={isSelected}
                      onCheckedChange={(checked) => tableRow.toggleSelected(checked === true)}
                    />
                  </TableCell>
                )}
                {columns.map((col, colIndex) => {
                  const value = getRowField(row, col.key)
                  const effectiveAlign = resolveColumnAlign(col)
                  const showInlineOpenCue =
                    rowsAreInteractive &&
                    !selectionToggleOnRowClick &&
                    rowActionColumnCount === 0 &&
                    colIndex === columns.length - 1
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
                        const cellNode = col.inlineEdit ? (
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
                        if (!showInlineOpenCue) return cellNode
                        return (
                          <div
                            className={cn(
                              "flex min-w-0 items-center gap-2",
                              effectiveAlign === "right" ? "justify-end" : "justify-between",
                            )}
                          >
                            <span className="min-w-0">{cellNode}</span>
                            <ChevronRight
                              data-slot="row-open-cue"
                              aria-hidden="true"
                              className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
                            />
                          </div>
                        )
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
                              <Spinner aria-hidden="true" className="size-3.5" />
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
                            className="h-7 w-7 pointer-coarse:size-11"
                            aria-label="Row actions"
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
                      {rowsAreInteractive && !selectionToggleOnRowClick ? (
                        <ChevronRight
                          data-slot="row-open-cue"
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground"
                        />
                      ) : null}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            )
          }),
        ])
      )}
    </TableBody>
  )
}
