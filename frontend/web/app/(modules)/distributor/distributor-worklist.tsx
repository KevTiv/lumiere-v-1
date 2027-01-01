"use client"

import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useTranslation } from "@lumiere/i18n"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useMemo, useRef } from "react"
import { useAccountMoves, useAccountPayments, usePartnerCreditHolds } from "@lumiere/query-hooks/hooks/accounting"
import { useContacts } from "@lumiere/query-hooks/hooks/crm"
import { useStockPickings, useStockQuants } from "@lumiere/query-hooks/hooks/inventory"
import {
  orderToCashRows,
  stateName,
  type OrderToCashException,
  type OrderToCashRow,
  type OrderToCashStage,
} from "@lumiere/query-hooks/hooks/order-to-cash"
import { useSaleOrders } from "@lumiere/query-hooks/hooks/sales"
import { useCurrencyFormat, usePermission, useRBAC } from "@lumiere/ui"
import { ListToolbar, ListToolbarField, ListToolbarFields } from "@lumiere/ui/composed/list-toolbar"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { ErpDataGrid, type ErpGridColumn } from "@lumiere/ui/entity-views/erp-data-grid"
import { mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { WorkspaceKpiStrip } from "@lumiere/ui/pages/workspace-kpi-strip"
import { RecordInspectorHeader, WorkspaceSplitView } from "@lumiere/ui/pages/workspace-split-view"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { useAuthorizedPeople } from "@/lib/use-authorized-people"
import { identityKey } from "../crm/my-activities"
import { useOperationalDay } from "../../../components/operational-followups"
import { distributorCollection, distributorElapsedDays, distributorFollowup, overdueDispatches } from "./distributor-followup"
import { OrderHandoffLinks, orderHref } from "../../../components/order-handoff-links"
import { AskAboutWorkspaceRecord } from "../../../components/ask-about-record-button"

function updateWorklistUrl(updates: Record<string, string>) {
  const url = new URL(window.location.href)
  for (const [key, value] of Object.entries(updates)) {
    if (value) url.searchParams.set(key, value)
    else url.searchParams.delete(key)
  }
  window.history.replaceState(null, "", url)
}

export function DistributorWorklist({ organizationId, companyId }: { organizationId: bigint; companyId: bigint }) {
  const { t } = useTranslation()
  const STAGE_LABELS: Record<OrderToCashStage, string> = {
    to_deliver: t("distributor.deliver"),
    to_invoice: t("distributor.invoice"),
    to_collect: t("distributor.collect"),
    settled: t("distributor.settled"),
  }

  const EXCEPTION_LABELS: Record<OrderToCashException, string> = {
    no_delivery: t("distributor.noDelivery"),
    delivery_incomplete: t("distributor.incomplete"),
    not_invoiced: t("distributor.unbilled"),
    collection_overdue: t("distributor.overdue"),
    collection_unverified: t("distributor.unavailable"),
    credit_hold: t("distributor.hold"),
  }

  const today = useOperationalDay()
  const searchParams = useSearchParams()
  const search = searchParams.get("q") ?? ""
  const requestedStage = searchParams.get("stage") ?? ""
  const canCheckDispatches = usePermission("stock_picking", "read").allowed
  const onlyLate = canCheckDispatches && requestedStage === "overdue-dispatches"
  const stage = onlyLate || Object.hasOwn(STAGE_LABELS, requestedStage) ? requestedStage : ""
  const overdueLabel = t("operationalWorkspaces.p2.delivery.overdue", { defaultValue: "Overdue dispatches" })
  const sort = searchParams.get("sort") ?? ""
  const selection = searchParams.get("exception")
  const searchInputRef = useRef<HTMLInputElement>(null)
  const { codeFor, locale, money } = useCurrencyFormat()

  const { permissionsReady } = useRBAC()
  const canReadOrders = usePermission("sale_order", "read").allowed
  const canReadPayments = usePermission("account_payment", "read").allowed
  const canReadAccounting = usePermission("module:accounting", "read").allowed
  const orders = moduleCollection(useSaleOrders(organizationId))
  const pickings = moduleCollection(useStockPickings(organizationId, undefined, canReadOrders, companyId))
  const invoices = moduleCollection(useAccountMoves(organizationId))
  const holds = moduleCollection(usePartnerCreditHolds(organizationId, { enabled: canReadOrders }))
  const contacts = moduleCollection(useContacts(organizationId))
  const quants = moduleCollection(useStockQuants(organizationId, undefined, true, companyId))
  const payments = moduleCollection(useAccountPayments(organizationId, { enabled: permissionsReady === true && canReadPayments }))
  const sourceState = permissionsReady === false
    ? { status: "loading" } as const
    : !canReadOrders
      ? { status: "denied" } as const
      : mergeModuleStates([orders.state, pickings.state, invoices.state, holds.state])

  const exceptionRows = useMemo(() => {
    if (sourceState.status !== "ready") return []
    return orderToCashRows(
      orders.rows,
      pickings.rows,
      invoices.rows,
      holds.rows,
      { organizationId, companyId },
      BigInt(Date.now()) * 1_000n,
    ).filter((row) => row.exceptions.length > 0)
  }, [sourceState.status, orders.rows, pickings.rows, invoices.rows, holds.rows, organizationId, companyId])

  const late = useMemo(
    () => canCheckDispatches && permissionsReady === true
      ? overdueDispatches(exceptionRows, { organizationId, companyId }, orders.rows, pickings.rows, today)
      : new Map<bigint, string>(),
    [canCheckDispatches, permissionsReady, exceptionRows, organizationId, companyId, orders.rows, pickings.rows, today],
  )

  const customerNames = useMemo(
    () => new Map(contacts.rows.flatMap((contact) =>
      contacts.state.status === "ready" && parseStrictU64(contact.organizationId) === organizationId &&
      (contact.companyId === null || parseStrictU64(contact.companyId) === companyId)
        ? [[String(contact.id), contact.name] as const] : [],
    )),
    [contacts.rows, contacts.state.status, organizationId, companyId],
  )
  const customerName = (row: OrderToCashRow) =>
    row.partnerId == null ? "—" : customerNames.get(String(row.partnerId)) || t("distributor.partnerLabel", { id: String(row.partnerId) })
  const orderName = (row: OrderToCashRow) => row.reference || t("distributor.orderLabel", { id: String(row.orderId) })
  const searchTerm = search.trim().toLocaleLowerCase()
  const visibleRows = exceptionRows.filter((row) =>
    (onlyLate ? late.has(row.orderId) : !stage || row.stage === stage) &&
    (!searchTerm || [String(row.orderId), orderName(row), customerName(row)].some((value) => value.toLocaleLowerCase().includes(searchTerm))),
  )
  if (sort === "newest") visibleRows.reverse()
  if (sort === "stage") visibleRows.sort((left, right) => STAGE_LABELS[left.stage].localeCompare(STAGE_LABELS[right.stage]))
  const pager = usePagedRows(visibleRows, `${search}:${stage}:${sort}`)
  const selected = visibleRows.find((row) => selection === `${companyId}:${row.orderId}`)
  const showPayments = permissionsReady === true && canReadPayments && canReadAccounting &&
    selected?.handoffs.invoices.some((invoice) => invoice.state === "posted") === true
  const collections = moduleCollection(useAccountPayments(organizationId, { enabled: showPayments }))
  const followup = selected && permissionsReady === true ? distributorFollowup(selected, { organizationId, companyId }, orders.rows, pickings.rows, invoices.rows) : null
  const canOpenDocument = usePermission(followup?.kind === "invoice" ? "module:accounting" : "module:inventory", "read").allowed
  const ownerId = identityKey(followup?.owner)
  const people = useAuthorizedPeople(Number(organizationId), Boolean(ownerId))
  const owner = ownerId && people.options.find((person) => person.value === ownerId)?.label
  const inspect = (row: OrderToCashRow) => updateWorklistUrl({ exception: `${companyId}:${row.orderId}` })
  const closeInspector = () => updateWorklistUrl({ exception: "" })

  const currencyByInvoice = useMemo(() => new Map(invoices.rows
    .filter((invoice) => String(invoice.companyId) === String(companyId))
    .map((invoice) => [String(invoice.id), invoice.currencyId] as const)),
  [invoices.rows, companyId])
  const openBalances = (row: OrderToCashRow) => {
    if (row.openBalance == null) return t("distributor.unavailable")
    const balances = new Map<string, number>()
    for (const invoice of row.handoffs.invoices) {
      if (invoice.state !== "posted" || invoice.residual == null || invoice.residual <= 0) continue
      const currency = currencyByInvoice.get(String(invoice.id))
      if (currency == null) return t("distributor.unavailable")
      const key = String(currency)
      balances.set(key, (balances.get(key) ?? 0) + invoice.residual)
    }
    return [...balances].map(([key, amount]) => codeFor(key)
      ? money(amount, key)
      : t("distributor.unknownCurrency", { amount: amount.toLocaleString(locale), id: key }),
    ).join(" · ") || "—"
  }

  const columns: ErpGridColumn<OrderToCashRow>[] = [
    {
      id: "order",
      header: t("distributor.order"),
      kind: "identity",
      render: (row) => (
        <Button
          className="h-auto min-h-8 px-0 whitespace-normal break-words text-left"
          variant="link"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            inspect(row)
          }}
          data-testid={`distributor-o2c-row-${row.orderId}`}
        >
          {orderName(row)}
        </Button>
      ),
    },
    { id: "customer", header: t("distributor.customer"), kind: "description", textValue: customerName, render: customerName },
    {
      id: "stage",
      header: t("distributor.stage"),
      kind: "status",
      render: (row) => <span data-testid={`distributor-o2c-stage-${row.orderId}`}>{STAGE_LABELS[row.stage]}</span>,
    },
    {
      id: "exceptions",
      header: t("distributor.exceptions"),
      render: (row) => (
        <div className="flex flex-wrap gap-1">
          {row.exceptions.map((exception) => (
            <Badge key={exception} variant="destructive" data-testid={`distributor-o2c-exception-${row.orderId}-${exception}`}>
              {exception === "delivery_incomplete" && late.has(row.orderId)
                ? t("operationalWorkspaces.p2.delivery.late", {
                    defaultValue: "Dispatch overdue · {{date}} UTC",
                    date: late.get(row.orderId),
                  })
                : EXCEPTION_LABELS[exception]}
            </Badge>
          ))}
        </div>
      ),
    },
    { id: "openBalance", header: t("distributor.balance"), kind: "money", render: openBalances },
  ]

  return (
    <div className="min-w-0 space-y-4">
      <WorkspaceKpiStrip label={t("distributor.metrics")} items={[
        {
          id: "exception-backlog",
          label: t("distributor.ordersWithIssues"),
          value: sourceState.status === "ready" ? exceptionRows.length : "—",
          onSelect: sourceState.status === "ready" ? () => updateWorklistUrl({ q: "", stage: "", exception: "" }) : undefined,
        },
        {
          id: "open-orders",
          label: t("distributor.openOrders"),
          value: canReadOrders && orders.state.status === "ready"
            ? orders.rows.filter((row) => String(row.companyId) === String(companyId) && !["done", "cancel", "cancelled"].includes(stateName(row.state))).length
            : "—",
        },
        {
          id: "open-invoices",
          label: t("distributor.openBalances"),
          value: invoices.state.status === "ready"
            ? invoices.rows.filter((row) =>
              String(row.companyId) === String(companyId) &&
              stateName(row.state) === "posted" &&
              stateName(row.moveType).replaceAll("_", "") === "outinvoice" &&
              Number(row.amountResidual) > 0,
            ).length
            : "—",
        },
        {
          id: "posted-payments",
          label: t("distributor.payments"),
          value: canReadPayments && payments.state.status === "ready"
            ? payments.rows.filter((row) => String(row.companyId) === String(companyId) && stateName(row.state) === "paid").length
            : "—",
        },
        {
          id: "low-stock-alerts",
          label: t("distributor.lowStock"),
          value: quants.state.status === "ready"
            ? quants.rows.filter((row) => String(row.companyId) === String(companyId) && (row.availableQuantity <= 0 || row.isOutdated === true)).length
            : "—",
        },
      ]} />
      <Card data-testid="distributor-o2c">
        <CardHeader>
          <CardTitle>{t("distributor.worklist")}</CardTitle>
          <CardDescription>{t("distributor.worklistHint")}</CardDescription>
          {sourceState.status === "ready" && (late.size > 0 || onlyLate) && (
            <CardAction>
              <Button
                type="button"
                variant={onlyLate ? "secondary" : "outline"}
                size="sm"
                className="pointer-coarse:min-h-11"
                aria-pressed={onlyLate}
                onClick={() => updateWorklistUrl({ stage: onlyLate ? "" : "overdue-dispatches", exception: "" })}
              >
                {overdueLabel}
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="min-w-0 space-y-3">
          {sourceState.status === "denied" && (
            <p role="status" data-testid="distributor-o2c-denied" className="text-sm text-muted-foreground">
              {t("distributor.denied")}
            </p>
          )}
          {sourceState.status === "error" && <ModuleDataNotice state={sourceState} />}
          {sourceState.status === "loading" && <Skeleton className="h-32 w-full" aria-label={t("distributor.loadingIssues")} />}
          {sourceState.status === "ready" && (
            <WorkspaceSplitView
              listDefaultSize={65}
              inspectorOpen={Boolean(selected)}
              onInspectorClose={closeInspector}
              inspectorTitle={t("distributor.issue")}
              list={
                <div className="min-w-0 space-y-3">
                  {selection && !selected && (
                    <div className="flex items-center justify-between gap-2 text-sm" role="status">
                      <span>{t("distributor.expired")}</span>
                      <Button type="button" variant="outline" size="sm" onClick={closeInspector}>{t("distributor.dismiss")}</Button>
                    </div>
                  )}
                  <ListToolbar>
                    <ListToolbarFields search={
                      <ListToolbarField label={t("distributor.search")}>
                        <Input
                          ref={searchInputRef}
                          type="search"
                          value={search}
                          placeholder={t("distributor.searchHint")}
                          onChange={(event) => updateWorklistUrl({ q: event.target.value, exception: "" })}
                        />
                      </ListToolbarField>
                    }>
                      <ListToolbarField label={t("distributor.stage")}>
                        <Select
                          value={stage || "all"}
                          onValueChange={(value) => updateWorklistUrl({ stage: value === "all" ? "" : value, exception: "" })}
                        >
                          <SelectTrigger aria-label={t("distributor.stage")} data-testid="distributor-stage-filter">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">{t("distributor.allStages")}</SelectItem>
                            {(late.size > 0 || onlyLate) && <SelectItem value="overdue-dispatches">{overdueLabel}</SelectItem>}
                            {Object.entries(STAGE_LABELS).map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </ListToolbarField>
                      <ListToolbarField label={t("distributor.sort")}>
                        <Select
                          value={sort === "newest" || sort === "stage" ? sort : "ascending"}
                          onValueChange={(value) => updateWorklistUrl({ sort: value === "ascending" ? "" : value })}
                        >
                          <SelectTrigger aria-label={t("distributor.sort")}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="ascending">{t("distributor.ascending")}</SelectItem>
                            <SelectItem value="newest">{t("distributor.descending")}</SelectItem>
                            <SelectItem value="stage">{t("distributor.stage")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </ListToolbarField>
                    </ListToolbarFields>
                  </ListToolbar>
                  <ErpDataGrid
                    data-testid="distributor-o2c-table"
                    rows={pager.pageRows}
                    columns={columns}
                    getRowId={(row) => String(row.orderId)}
                    onRowOpen={inspect}
                    activeRowId={selected ? String(selected.orderId) : undefined}
                    searchInputRef={searchInputRef}
                    viewportLabel={t("distributor.worklist")}
                    emptyState={
                      <p className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground" data-testid="distributor-o2c-empty">
                        {exceptionRows.length ? t("distributor.noMatches") : t("distributor.empty")}
                      </p>
                    }
                  />
                  <TablePager {...pager} />
                </div>
              }
              inspector={selected && (
                <div className="min-w-0 space-y-3 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)" data-testid="distributor-o2c-inspector">
                  <RecordInspectorHeader
                    title={orderName(selected)}
                    subtitle={`${customerName(selected)} · ${STAGE_LABELS[selected.stage]}`}
                    onClose={closeInspector}
                  />
                  <p className="text-sm">{selected.exceptions.map((exception) => EXCEPTION_LABELS[exception]).join(", ")}</p>
                  {followup && (
                    <div className="space-y-1 text-sm" data-testid="distributor-next-step">
                      {followup.date != null && (
                        <p>
                          {followup.kind === "scheduled" ? t("operationalWorkspaces.p2.delivery.schedule", { defaultValue: "Delivery scheduled" })
                            : followup.kind === "delivered" ? t("operationalWorkspaces.p2.delivery.done", { defaultValue: "Delivery completed" })
                            : followup.kind === "invoice" ? t("operationalWorkspaces.p2.delivery.due", { defaultValue: "Payment due" })
                            : t("operationalWorkspaces.p2.delivery.confirmed", { defaultValue: "Order confirmed" })}
                          {" · "}{new Date(followup.date).toISOString().slice(0, 10)} UTC
                          {" · "}{new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(distributorElapsedDays(followup.date, Date.now()), "day")}
                        </p>
                      )}
                      {owner && <p className="wrap-anywhere text-muted-foreground">
                        {followup.kind === "scheduled" ? t("operationalWorkspaces.p2.delivery.assignee", { defaultValue: "Delivery assignee" })
                          : followup.kind === "invoice" ? t("operationalWorkspaces.p2.delivery.invoiceOwner", { defaultValue: "Invoice owner" })
                          : t("operationalWorkspaces.p2.delivery.orderOwner", { defaultValue: "Order owner" })}
                        {" · "}{owner}
                      </p>}
                      {canOpenDocument && followup.href && (
                        <Link className="text-primary hover:underline" href={followup.href}>
                          {followup.kind === "invoice" ? t("operationalWorkspaces.p2.delivery.openInvoice", { defaultValue: "Review outstanding invoice" })
                            : followup.kind === "scheduled" ? t("operationalWorkspaces.p2.delivery.openDelivery", { defaultValue: "Review pending delivery" })
                            : t("operationalWorkspaces.p2.delivery.proof", { defaultValue: "Check completed delivery" })}
                        </Link>
                      )}
                    </div>
                  )}
                  <AskAboutWorkspaceRecord actionKey="distributor.exception.open" companyId={companyId}
                    recordId={selected.orderId} label={orderName(selected)} distributorEnabled />
                  <Link className="text-sm text-primary hover:underline" href={orderHref(selected.orderId)} data-testid={`distributor-o2c-order-${selected.orderId}`}>
                    {t("distributor.openOrder")}
                  </Link>
                  <OrderHandoffLinks
                    handoffs={showPayments && collections.state.status === "ready"
                      ? distributorCollection(selected, { organizationId, companyId }, collections.rows)
                      : selected.handoffs}
                    testIdPrefix={`distributor-o2c-${selected.orderId}`}
                  />
                  {showPayments && collections.state.status !== "ready" && (
                    <ModuleDataNotice state={collections.state} />
                  )}
                </div>
              )}
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}
