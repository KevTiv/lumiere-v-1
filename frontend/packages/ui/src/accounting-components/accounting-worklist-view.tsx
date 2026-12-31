"use client"

import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { MoreHorizontal } from "lucide-react"
import { Card, CardContent, CardHeader } from "../components/card"
import { Button } from "../components/button"
import { Badge } from "../components/badge"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"
import type { TableDensity } from "../hooks/use-table-density"
import { cn } from "../lib/utils"
import { KpiStrip } from "../components/kpi-strip"
import { EmptyStateCard } from "../components/empty-state-card"
import { useEntityTable } from "../entity-views/use-entity-table"
import { useEntityTableExport } from "../entity-views/use-entity-table-export"
import { ListViewBoundary, useListViews } from "../lib/list-view-sync"
import { useRBAC } from "../lib/rbac-context"
import type { AccountMove } from "../lib/accounting-types"
import type { ModuleDataState } from "../lib/module-data-state"
import type { EntityColumn } from "../lib/entity-view-types"
import { workspaceStyles } from "../lib/workspace-styles"
import { accountingListStatusBadgeClass } from "../lib/theme-colors"
import {
  moveStateIsDraft,
  moveTypeIsInvoiceOrRefund,
} from "../lib/accounting-move-utils"
import {
  accountingListReturnHref,
  commitRecordListFor,
  consumeRecordListReturnContext,
  readRecordListReturnContext,
  rememberRecordList,
  type RecordListReturnContext,
} from "../lib/record-list-context"
import { ModuleDataNotice } from "../pages/module-data-notice"
import { useCurrencyFormat } from "../lib/currency-context"
import {
  accountingCurrencySummaries,
  accountingDocumentHref,
  accountingListMoney,
  listMoney,
  matchesAccountingListFilters,
  type AccountingListDisplayProps,
} from "./accounting-list-display"
import { AccountingWorklistToolbar } from "./accounting-worklist-toolbar"
import {
  accountingWorklistKey,
  accountingWorklistRow,
  EMPTY_WORKLIST,
  readAccountingWorklistPreferences,
  saveAccountingWorklist,
  scopedAccountingMoves,
  worklistId,
  type AccountingWorklistPreferences,
  type AccountingWorklistRow,
  type AccountingWorklistScope,
  type AccountingWorklistView,
} from "./accounting-worklist-model"

export interface AccountingWorklistProps extends AccountingListDisplayProps {
  worklistScope?: AccountingWorklistScope
  sourceState?: ModuleDataState
  /** Separates saved filters for a prefiltered list from the broad worklist. */
  preferenceContext?: string
}
interface AccountingWorklistViewProps extends AccountingWorklistProps {
  viewSettings?: ReactNode
  density?: TableDensity
  kind: "invoice" | "bill"
  rows: AccountMove[]
  onSelect?: (move: AccountMove) => void
  onCreate?: () => void
  onPay?: (move: AccountMove) => void
  onSend?: (move: AccountMove) => void
  onDownload?: (move: AccountMove) => void
  onRecalculateTotals?: (move: AccountMove) => void
}

const rowTarget = "min-h-(--finance-row-target) pointer-coarse:min-h-11"

function isMoneyColumn(key: string): key is "amountTotal" | "amountResidual" {
  return key === "amountTotal" || key === "amountResidual"
}

/** Hard boundary: never render cached rows/totals or actions from an unavailable or changed scope. */
export function AccountingWorklistView(props: AccountingWorklistViewProps) {
  const { t } = useTranslation()
  if (props.sourceState && props.sourceState.status !== "ready")
    return props.sourceState.status === "loading" ? (
      <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
        {t("common.loading", { defaultValue: "Loading…" })}
      </p>
    ) : (
      <ModuleDataNotice state={props.sourceState} />
    )
  if (
    !worklistId(props.worklistScope?.organizationId) ||
    !worklistId(props.worklistScope?.companyId)
  )
    return (
      <ModuleDataNotice
        state={{
          status: "error",
          message: t("accounting.worklists.scopeRequired", {
            defaultValue:
              "Select an organization and company to view these records.",
          }),
        }}
      />
    )
  const uncertainScope = props.rows.some(
    (row) =>
      !worklistId(row.organizationId) ||
      !worklistId(row.companyId) ||
      (worklistId(row.organizationId) ===
        worklistId(props.worklistScope?.organizationId) &&
        worklistId(row.companyId) ===
          worklistId(props.worklistScope?.companyId) &&
        !worklistId(row.id))
  )
  if (uncertainScope)
    return (
      <ModuleDataNotice
        state={{
          status: "error",
          message: t("accounting.worklists.incompleteScope", {
            defaultValue:
              "Record identity or company scope is unavailable. Refresh the complete records before using this worklist.",
          }),
        }}
      />
    )
  const key = `${props.kind}:${props.worklistScope?.organizationId}:${props.worklistScope?.companyId}:${props.worklistScope?.userId ?? "session"}`
  return (
    <ListViewBoundary key={key} listId={props.kind === "bill" ? "bills" : "invoices"}
      company={String(props.worklistScope?.companyId)} organization={String(props.worklistScope?.organizationId)}>
      <ReadyAccountingWorklist {...props} />
    </ListViewBoundary>
  )
}

function useWorklistPreferences(key: string | null) {
  const [preferences, setPreferences] =
    useState<AccountingWorklistPreferences | null>(
      key ? null : { current: EMPTY_WORKLIST, saved: [] }
    )
  const [persistent, setPersistent] = useState(false)
  useEffect(() => {
    if (!key) return
    try {
      const raw: unknown = JSON.parse(
        window.localStorage.getItem(key) ?? "null"
      )
      setPreferences(readAccountingWorklistPreferences(raw))
      setPersistent(true)
    } catch {
      setPreferences({ current: EMPTY_WORKLIST, saved: [] })
      setPersistent(false)
    }
  }, [key])
  const update = (next: AccountingWorklistPreferences) => {
    setPreferences(next)
    if (key && persistent) {
      try {
        window.localStorage.setItem(
          key,
          JSON.stringify({ version: 1, ...next })
        )
      } catch {
        setPersistent(false)
      }
    }
  }
  return { preferences, update, persistent }
}

function ReadyAccountingWorklist(props: AccountingWorklistViewProps) {
  const { t } = useTranslation()
  const storageKey = accountingWorklistKey(props.worklistScope, props.kind)
  const preferenceKey = storageKey && props.preferenceContext ? `${storageKey}:${props.preferenceContext}` : storageKey
  const sync = useListViews()
  const { preferences, update, persistent } = useWorklistPreferences(preferenceKey)
  const [startingView, setStartingView] = useState(() => {
    if (!sync?.initial) return null
    const { current } = readAccountingWorklistPreferences({version: 1, current: sync.initial})
    return props.preferenceContext || Object.keys(props.initialFilters ?? {}).length
      ? { ...EMPTY_WORKLIST, hiddenColumns: current.hiddenColumns } : current
  })
  // Mount the table owner only after its effective saved filters are known.
  if (!preferences) return <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">{t("common.loading", { defaultValue: "Loading…" })}</p>
  return <AccountingWorklistTable {...props} preferences={startingView ? {...preferences, current: startingView} : preferences}
    update={startingView ? (next) => setStartingView(next.current) : update} persistent={persistent} storageKey={storageKey} />
}

function AccountingWorklistTable({
  kind,
  viewSettings,
  density = "comfortable",
  rows,
  worklistScope,
  currencyOptions = [],
  initialFilters = {},
  onInitialFilterClear,
  onSelect,
  onCreate,
  onPay,
  onSend,
  onDownload,
  onRecalculateTotals,
  preferences,
  update,
  persistent,
  storageKey,
}: AccountingWorklistViewProps & {
  preferences: AccountingWorklistPreferences
  update: (next: AccountingWorklistPreferences) => void
  persistent: boolean
  storageKey: string | null
}) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const { checkPermission } = useRBAC()
  const current = preferences.current
  const worklistRef = useRef<HTMLDivElement>(null)
  const restoredOnce = useRef(false)
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const isBill = kind === "bill"
  const canCreate = checkPermission("account_move", "create").allowed
  const canWrite = checkPermission("account_move", "write").allowed
  const canRead = checkPermission("account_move", "read").allowed
  const title = isBill
    ? t("accounting.bills.title")
    : t("accounting.invoices.title")
  const newLabel = isBill
    ? t("accounting.actions.newBill")
    : t("accounting.actions.newInvoice")
  const openLabel = t("accounting.worklists.openStatus", {
    defaultValue: "Open",
  })
  const statusLabels = {
    draft: t("accounting.states.draft"),
    sent: openLabel,
    pending: openLabel,
    approved: t("accounting.states.approved"),
    partial: t("accounting.states.partial"),
    paid: t("accounting.states.paid"),
    overdue: t("accounting.states.overdue"),
    cancelled: t("accounting.states.cancelled"),
    unavailable: t("accounting.worklists.unavailable", {
      defaultValue: "Unavailable",
    }),
  }
  const statuses = (
    isBill
      ? [
          "draft",
          "pending",
          "partial",
          "paid",
          "overdue",
          "cancelled",
          "unavailable",
        ]
      : [
          "draft",
          "sent",
          "partial",
          "paid",
          "overdue",
          "cancelled",
          "unavailable",
        ]
  ).map((value) => ({
    value,
    label: statusLabels[value as keyof typeof statusLabels],
  }))
  const columns: EntityColumn[] = [
    {
      key: "name",
      label: isBill
        ? t("accounting.bills.billNumber")
        : t("accounting.invoices.title"),
    },
    {
      key: "partner",
      label: isBill
        ? t("accounting.bills.vendor")
        : t("accounting.invoices.customer"),
    },
    {
      key: "issueDate",
      label: isBill
        ? t("accounting.bills.billDate")
        : t("accounting.invoices.issueDate"),
      type: "date",
    },
    { key: "dueDate", label: t("accounting.invoices.dueDate"), type: "date" },
    {
      key: "amountTotal",
      label: t("accounting.invoices.amount"),
      type: "number",
    },
    {
      key: "amountResidual",
      label: t("accounting.invoices.balanceDue"),
      type: "number",
    },
    {
      key: "currency",
      label: t("accounting.worklists.currency", { defaultValue: "Currency" }),
    },
    { key: "status", label: t("accounting.journalEntries.state") },
  ]
  const scoped = useMemo(
    () => scopedAccountingMoves(rows, worklistScope),
    [rows, worklistScope]
  )
  const normalized = useMemo(
    () =>
      scoped.map((move) => {
        const id = worklistId(move.currencyId)
        const option = currencyOptions.find((currency) => currency.value === id)
        return accountingWorklistRow(
          move,
          kind,
          option?.label || option?.code || (id ? `Currency #${id}` : "—")
        )
      }),
    [scoped, currencyOptions, kind]
  )
  const linked = { ...initialFilters }
  delete linked.search
  delete linked.status
  delete linked.currencyId
  delete linked.queue
  const effective = { ...current.filters }
  // Explicit URL values override local equivalents, rather than intersecting with hidden preferences.
  for (const key of ["status", "currencyId", "queue"] as const)
    if (initialFilters[key] !== undefined) effective[key] = initialFilters[key]
  const matching = normalized.filter((row) => {
    const move = {
      ...row.source,
      invoiceDateDue:
        row.dueDate === undefined
          ? null
          : { microsSinceUnixEpoch: BigInt(row.dueDate) * 1000n },
    }
    if (!matchesAccountingListFilters(move, linked, kind)) return false
    if (
      effective.queue &&
      !["pending", "open", "overdue"].includes(effective.queue)
    )
      return false
    if (
      effective.queue === "pending" &&
      !["sent", "pending", "approved", "partial"].includes(row.status)
    )
      return false
    if (
      effective.queue === "open" &&
      !(
        accountMoveState.id(move.state) === "Posted" &&
        typeof move.amountResidual === "number" &&
        move.amountResidual > 0
      )
    )
      return false
    if (effective.queue === "overdue" && row.status !== "overdue") return false
    return true
  })
  const filterKey = JSON.stringify([initialFilters.search ?? current.search, Object.entries({ ...linked, ...effective }).sort(([a], [b]) => a.localeCompare(b))])
  const [restored] = useState(() => storageKey && typeof window !== "undefined"
    ? readRecordListReturnContext("/accounting/invoices", { key: storageKey, href: window.location.pathname + window.location.search, filterKey })
    : undefined)
  const engine = useEntityTable({
    columns,
    data: matching,
    rowKey: "id",
    pageSize: 25,
    searchKeys: ["name", "partner"],
    search: initialFilters.search ?? current.search,
    filters: { status: effective.status, currencyId: effective.currencyId },
    initialSorting: restored?.sorting,
    initialPage: restored?.page,
  })
  const visibleColumns = columns.filter(
    (column) => !current.hiddenColumns.includes(column.key)
  )
  // CSV always retains currency context, even when that display column is hidden.
  const exportColumns = visibleColumns.some(
    (column) => column.key === "currency"
  )
    ? visibleColumns
    : [...visibleColumns, columns[6]!]
  const { exportCsv } = useEntityTableExport({
    columns: exportColumns,
    filteredRows: engine.sortedRows,
    selectedRows: engine.selectedRows,
    listViewKey: `accounting-${kind}s`,
  })
  useEffect(() => {
    if (!restored || restoredOnce.current) return
    const frame = requestAnimationFrame(() => {
      const owner = worklistRef.current
      if (!owner) return
      restoredOnce.current = true
      const scroller = owner.closest<HTMLElement>('[data-slot="sidebar-inset"]') ?? document.scrollingElement
      if (scroller) scroller.scrollTop = restored.scrollTop
      const table = tableViewportRef.current
      if (table) {
        table.scrollLeft = restored.scrollLeft
        table.scrollTop = restored.tableScrollTop ?? 0
      }
      const row = [...owner.querySelectorAll<HTMLElement>("[data-record-return-id]")].find((element) => element.dataset.recordReturnId === restored.rowId)
      const target = restored.focus === "row" && row?.tabIndex === 0 ? row : row?.querySelector<HTMLElement>("a[href]")
      target?.focus({ preventScroll: true })
      if (table && target && table.scrollHeight > table.clientHeight) {
        const viewport = table.getBoundingClientRect()
        const headerBottom = table.querySelector("thead")?.getBoundingClientRect().bottom ?? viewport.top
        const targetBounds = target.getBoundingClientRect()
        // Keep the focused record clear of the sticky header, even when an older
        // snapshot had only the outer scroll position or density has changed.
        if (targetBounds.top < headerBottom) table.scrollTop += targetBounds.top - headerBottom
        else if (targetBounds.bottom > viewport.bottom) table.scrollTop += targetBounds.bottom - viewport.bottom
      }
      consumeRecordListReturnContext("/accounting/invoices", restored.key)
    })
    return () => cancelAnimationFrame(frame)
  }, [restored])
  const rememberSelection = (rowId: string, focus: "link" | "row") => {
    const ids = (engine.sortedRows as AccountingWorklistRow[]).map((row) => row.id)
    const owner = worklistRef.current
    const href = storageKey ? accountingListReturnHref(window.location.pathname + window.location.search, storageKey) : undefined
    const scroller = owner?.closest<HTMLElement>('[data-slot="sidebar-inset"]') ?? document.scrollingElement
    const table = tableViewportRef.current
    const snapshot: RecordListReturnContext | undefined = storageKey && href ? {
      key: storageKey, href, filterKey, sorting: engine.sorting.map((sort) => ({ ...sort })),
      page: engine.currentPage, rowId, focus, scrollTop: scroller?.scrollTop ?? 0, scrollLeft: table?.scrollLeft ?? 0,
      tableScrollTop: table?.scrollTop ?? 0,
    } : undefined
    rememberRecordList(ids, snapshot)
    return { ids, snapshot }
  }
  const filtered = engine.sortedRows as AccountingWorklistRow[]
  const summaries = accountingCurrencySummaries(
    filtered.map((row) => row.source),
    currencyOptions
  ).map((group) => ({
    ...group,
    total:
      group.total !== null && Number.isFinite(group.total) ? group.total : null,
    residual:
      group.residual !== null && Number.isFinite(group.residual)
        ? group.residual
        : null,
  }))
  const currencies = [
    ...new Set(normalized.map((row) => row.currencyId).filter(Boolean)),
  ].map((id) => ({
    value: id,
    label:
      currencyOptions.find((currency) => currency.value === id)?.label ||
      currencyOptions.find((currency) => currency.value === id)?.code ||
      `Currency #${id}`,
  }))
  const change = (next: AccountingWorklistView) => {
    if (preferences) update({ ...preferences, current: next })
    engine.clearSelection()
  }
  const clear = () => {
    change({
      ...current,
      search: "",
      filters: { status: "", currencyId: "", queue: "" },
    })
    onInitialFilterClear?.("*")
  }
  const selectQueue = (queue: string) =>
    change({
      ...current,
      filters: {
        ...current.filters,
        status: "",
        queue: current.filters.queue === queue ? "" : queue,
      },
    })
  return (
    <div
      className="@container/worklist min-w-0 space-y-(--section-gap)"
      ref={worklistRef}
      data-testid={`accounting-${kind}-worklist`}
    >
      <KpiStrip
        className="grid-cols-2 @min-[38rem]/worklist:grid-cols-4"
        tiles={[
          {
            key: "total",
            label: isBill
              ? t("accounting.bills.totalBills")
              : t("accounting.invoices.totalInvoices"),
            value: normalized.length,
            active: false,
          },
          ...(["paid", "pending", "overdue"] as const).map((key) => ({
            key,
            label: key === "pending" ? openLabel : statusLabels[key],
            value: normalized.filter((row) =>
              key === "pending"
                ? ["sent", "pending", "approved", "partial"].includes(
                    row.status
                  )
                : row.status === key
            ).length,
            active:
              key === "paid"
                ? current.filters.status === "paid"
                : current.filters.queue === key,
            onSelect: () =>
              key === "paid"
                ? change({
                    ...current,
                    filters: {
                      ...current.filters,
                      status: current.filters.status === "paid" ? "" : "paid",
                      queue: "",
                    },
                  })
                : selectQueue(key),
          })),
        ]}
      />
      <Card className="min-w-0">
        <CardHeader className="min-w-0 gap-2">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <h2 className={workspaceStyles.sectionTitle}>{title}</h2>
            {normalized.length > 0 && canCreate && onCreate && (
              <Button variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 leading-4" onClick={onCreate}>
                {newLabel}
              </Button>
            )}
          </div>
          <AccountingWorklistToolbar
            value={current}
            onChange={change}
            saved={preferences.saved}
            onSave={(name) =>
              update({
                ...preferences,
                saved: saveAccountingWorklist(preferences.saved, name, current),
              })
            }
            onRemove={(name) =>
              update({
                ...preferences,
                saved: preferences.saved.filter((view) => view.name !== name),
              })
            }
            columns={columns}
            currencies={currencies}
            statuses={statuses}
            persistent={persistent}
            viewSettings={viewSettings}
            initialFilters={initialFilters}
            onInitialFilterClear={onInitialFilterClear}
            activeFilterCount={Object.values(effective).filter(Boolean).length}
            onClearFilters={clear}
            selectedCount={engine.selectedRows.length}
            onClearSelection={engine.clearSelection}
            onExport={canRead && filtered.length > 0 ? exportCsv : undefined}
          />
        </CardHeader>
        <CardContent className="min-w-0 space-y-2">
          <p className={workspaceStyles.sectionDescription}>
            {filtered.length}{" "}
            {filtered.length === 1
              ? t("accounting.worklists.matchingRecord", { defaultValue: "matching record" })
              : t("accounting.worklists.matchingRecords", {
                  defaultValue: "matching records · totals reflect the current filters, across all pages",
                })}
          </p>
          {filtered.length === 0 ? (
            <div className="min-w-0 [&_button]:min-h-11">
              <EmptyStateCard
                compact
                data-testid={
                  normalized.length === 0
                    ? "entity-empty-first-time"
                    : "entity-empty-no-results"
                }
                title={
                  normalized.length === 0
                    ? isBill
                      ? t("accounting.bills.emptyState.title", {
                          defaultValue: "No vendor bills yet",
                        })
                      : t("accounting.invoices.emptyState.title", {
                          defaultValue: "No invoices yet",
                        })
                    : t("common.entityView.noResults.title", {
                        defaultValue: "No matching records",
                      })
                }
                primaryAction={
                  normalized.length === 0
                    ? canCreate && onCreate
                      ? { label: newLabel, onClick: onCreate }
                      : undefined
                    : {
                        label: t("common.entityView.noResults.clear", {
                          defaultValue: "Clear filters",
                        }),
                        onClick: clear,
                      }
                }
              />
            </div>
          ) : (
            <div
              className="min-w-0 max-w-full"
              onClickCapture={(event) => {
                if (!(event.target instanceof Element)) return
                const row = event.target.closest<HTMLElement>("[data-record-return-id]")
                if (!row?.dataset.recordReturnId) return
                const anchor = event.target.closest("a[href]")
                const { ids, snapshot } = rememberSelection(row.dataset.recordReturnId, anchor ? "link" : "row")
                if (anchor) commitRecordListFor(anchor.getAttribute("href") ?? undefined, ids, snapshot)
              }}
            >
              <Table
                pagination={false}
                bounded={engine.pageRows.length >= BOUNDED_TABLE_ROW_COUNT}
                viewportRef={tableViewportRef}
                viewportLabel={t("common.entityView.records", { defaultValue: "Records" })}
              >
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12 min-w-12">
                      <span className="sr-only">
                        {t("accounting.worklists.selection", {
                          defaultValue: "Export selection",
                        })}
                      </span>
                    </TableHead>
                    {visibleColumns.map((column) => (
                      <TableHead
                        key={column.key}
                        className={cn(
                          "whitespace-normal break-words p-0",
                          column.key === "name" && "min-w-28",
                          column.key === "partner" && "min-w-40",
                          column.key !== "name" && column.key !== "partner" && "w-px",
                          column.type === "date" && "min-w-28",
                          isMoneyColumn(column.key) && "min-w-28 text-right",
                          column.key === "currency" && "min-w-24",
                          column.key === "status" && "min-w-28",
                        )}
                        aria-sort={
                          engine.sortedBy?.id === column.key
                            ? engine.sortedBy.desc
                              ? "descending"
                              : "ascending"
                            : "none"
                        }
                      >
                        <TableSortButton
                          className={isMoneyColumn(column.key) ? "justify-end text-right" : undefined}
                          onClick={() => engine.toggleSort(column.key)}
                        >
                          <span>{column.label}</span>
                          {engine.sortedBy?.id === column.key && (
                            <span aria-hidden="true" className="order-first">
                              {engine.sortedBy.desc ? "↓" : "↑"}
                            </span>
                          )}
                        </TableSortButton>
                      </TableHead>
                    ))}
                    <TableHead className="w-12 min-w-12">
                      <span className="sr-only">
                        {t("accounting.worklists.actions", {
                          defaultValue: "Actions",
                        })}
                      </span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                {/* Align the first line of wrapped text with the centered row controls. */}
                <TableBody className={cn(
                  "[--table-cell-y:calc((var(--finance-row-target)-1lh)/2)]",
                  density === "compact"
                    ? "[--finance-row-target:2rem] pointer-coarse:[--finance-row-target:2.75rem]"
                    : "[--finance-row-target:2.5rem] pointer-coarse:[--finance-row-target:3rem]",
                )}>
                  {engine.pageRows.map((tableRow) => {
                    const row = tableRow.original as AccountingWorklistRow
                    const move = row.source
                    const canRecalculate =
                      canWrite &&
                      onRecalculateTotals &&
                      moveStateIsDraft(move.state) &&
                      moveTypeIsInvoiceOrRefund(move.moveType)
                    const canPay =
                      canWrite &&
                      isBill &&
                      onPay &&
                      row.status !== "unavailable" &&
                      accountMoveState.id(move.state) === "Posted" &&
                      typeof move.amountResidual === "number" &&
                      Number.isFinite(move.amountResidual) &&
                      move.amountResidual > 0
                    return (
                      <TableRow
                        key={row.id}
                        data-testid={`entity-row-${row.id}`}
                        data-record-return-id={row.id}
                        data-state={
                          tableRow.getIsSelected() ? "selected" : undefined
                        }
                        className={onSelect ? "cursor-pointer" : undefined}
                        onClick={() => onSelect?.(move)}
                        onKeyDown={(event) => {
                          if (
                            event.target === event.currentTarget &&
                            onSelect &&
                            (event.key === "Enter" || event.key === " ")
                          ) {
                            event.preventDefault()
                            rememberSelection(row.id, "row")
                            onSelect(move)
                          }
                        }}
                        tabIndex={onSelect ? 0 : undefined}
                      >
                        <TableCell className="p-0">
                          <label
                            className={cn(rowTarget, "flex min-w-11 cursor-pointer items-center justify-center")}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.name}`}
                              checked={tableRow.getIsSelected()}
                              onChange={tableRow.getToggleSelectedHandler()}
                              className="size-4 accent-primary"
                            />
                          </label>
                        </TableCell>
                        {visibleColumns.map((column) => (
                          <TableCell
                            key={column.key}
                            className={cn(
                              "whitespace-normal [overflow-wrap:anywhere]",
                              column.key === "name" && "py-0",
                              (column.type === "date" || (column.key === "status" && density === "compact")) && "whitespace-nowrap",
                              isMoneyColumn(column.key) && "text-right whitespace-nowrap tabular-nums",
                            )}
                          >
                            {column.key === "name" ? (
                              <a
                                className={cn(rowTarget, "block w-fit rounded-sm py-[var(--table-cell-y)] font-medium underline-offset-4 pointer-coarse:min-w-11 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}
                                href={accountingDocumentHref(move)}
                                onClick={(event) => event.stopPropagation()}
                              >
                                {row.name}
                              </a>
                            ) : column.key === "issueDate" ||
                              column.key === "dueDate" ? (
                              row[column.key] === undefined ? (
                                "—"
                              ) : (
                                new Date(row[column.key]!).toLocaleDateString(
                                  undefined,
                                  {
                                    year: "numeric",
                                    month: "short",
                                    day: "numeric",
                                    timeZone: "UTC",
                                  }
                                )
                              )
                            ) : isMoneyColumn(column.key) ? (
                              accountingListMoney(
                                row[column.key],
                                move,
                                currencyOptions,
                                locale
                              )
                            ) : column.key === "status" ? (
                              <Badge
                                className={
                                  row.status === "unavailable"
                                    ? undefined
                                    : accountingListStatusBadgeClass[row.status]
                                }
                              >
                                {statusLabels[row.status]}
                              </Badge>
                            ) : (
                              String(row[column.key] ?? "—")
                            )}
                          </TableCell>
                        ))}
                        <TableCell className="py-0">
                          {(onSelect ||
                            canRecalculate ||
                            canPay ||
                            (canRead && (onSend || onDownload))) && (
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                asChild
                                onClick={(event) => event.stopPropagation()}
                              >
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className={cn(rowTarget, "size-8 focus-visible:ring-inset focus-visible:ring-offset-0")}
                                  aria-label={`Actions for ${move.name || move.id}`}
                                >
                                  <MoreHorizontal className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {onSelect && (
                                  <DropdownMenuItem
                                    className="min-h-11"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      rememberSelection(row.id, "row")
                                      onSelect(move)
                                    }}
                                  >
                                    {t(
                                      "accounting.invoices.invoiceActions.viewDetails"
                                    )}
                                  </DropdownMenuItem>
                                )}
                                {canRead && onSend && !isBill && (
                                  <DropdownMenuItem
                                    className="min-h-11"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onSend(move)
                                    }}
                                  >
                                    {t(
                                      "accounting.invoices.invoiceActions.send"
                                    )}
                                  </DropdownMenuItem>
                                )}
                                {canRead && onDownload && (
                                  <DropdownMenuItem
                                    className="min-h-11"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onDownload(move)
                                    }}
                                  >
                                    {t(
                                      "accounting.invoices.invoiceActions.downloadPDF"
                                    )}
                                  </DropdownMenuItem>
                                )}
                                {canRecalculate && (
                                  <DropdownMenuItem
                                    className="min-h-11"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onRecalculateTotals?.(move)
                                    }}
                                  >
                                    {isBill
                                      ? t(
                                          "accounting.bills.billActions.recalculateTotals"
                                        )
                                      : t(
                                          "accounting.invoices.invoiceActions.recalculateTotals"
                                        )}
                                  </DropdownMenuItem>
                                )}
                                {canPay && (
                                  <DropdownMenuItem
                                    className="min-h-11"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onPay?.(move)
                                    }}
                                  >
                                    {t("accounting.bills.billActions.payBill")}
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {engine.pageCount > 1 && (
            <nav
              aria-label={t("accounting.worklists.pagination", {
                defaultValue: "Worklist pages",
              })}
              className="flex flex-wrap items-center justify-end gap-2"
            >
              <Button
                variant="outline"
                disabled={engine.currentPage === 1}
                onClick={() => engine.setPage(engine.currentPage - 1)}
              >
                {t("accounting.worklists.previous", {
                  defaultValue: "Previous",
                })}
              </Button>
              <span className="text-xs tabular-nums">
                {engine.currentPage} / {engine.pageCount}
              </span>
              <Button
                variant="outline"
                disabled={engine.currentPage === engine.pageCount}
                onClick={() => engine.setPage(engine.currentPage + 1)}
              >
                {t("common.next", { defaultValue: "Next" })}
              </Button>
            </nav>
          )}
          <section
            aria-label="Totals by currency"
            className="grid min-w-0 gap-3 @min-[32rem]/worklist:grid-cols-2 @min-[54rem]/worklist:grid-cols-3"
          >
            {summaries.map((group) => (
              <div
                key={group.key}
                role="group"
                aria-label={group.label}
                className={`${workspaceStyles.surface} min-w-0 space-y-2 p-(--panel-padding) text-sm`}
              >
                <h3 className="font-semibold [overflow-wrap:anywhere]">{group.label}</h3>
                <dl className="space-y-2">
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-xs text-muted-foreground">
                      {t("accounting.invoices.total", { defaultValue: "Total" })}
                    </dt>
                    <dd className={workspaceStyles.metricValue}>
                      {group.total === null
                        ? "—"
                        : listMoney(group.total, group.currency, locale)}
                    </dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-xs text-muted-foreground">
                      {t("accounting.invoices.balanceDue")}
                    </dt>
                    <dd className={workspaceStyles.metricValue}>
                      {group.residual === null
                        ? "—"
                        : listMoney(group.residual, group.currency, locale)}
                    </dd>
                  </div>
                </dl>
              </div>
            ))}
          </section>
        </CardContent>
      </Card>
    </div>
  )
}
