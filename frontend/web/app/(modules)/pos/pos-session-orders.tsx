"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EntityView,
  posOrdersTableConfig,
  useCurrencyFormat,
} from "@lumiere/ui"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@lumiere/ui/components/table"
import { usePosOrders } from "@lumiere/query-hooks/hooks/pos-orders"
import { filterPosOrdersBySession } from "@lumiere/query-hooks/hooks/pos-orders-pages"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { inPosScope, posHourlySales, posSessionCoverage } from "./pos-hourly-sales"
import { posOrderDisplayRow } from "./pos-order-rows"

interface Props {
  orderIds: unknown
  orderCount: unknown
  scope: Parameters<typeof posHourlySales>[1]
  showHourly?: boolean
  currencyId?: bigint
}

export function PosSessionOrders({ orderIds, orderCount, scope, currencyId, showHourly = false }: Props) {
  const { t } = useTranslation()
  const { money, codeFor, locale } = useCurrencyFormat()
  const [hourlyOpen, setHourlyOpen] = useState(showHourly)
  const [selected, setSelected] = useState<string | null>(null)
  const query = usePosOrders(scope.organizationId, scope.companyId)
  if (query.error)
    return (
      <Empty data-testid="pos-session-orders-error">
        <EmptyHeader>
          <EmptyTitle>{t("pos.orders.error", { defaultValue: "Orders could not be loaded" })}</EmptyTitle>
          <EmptyDescription>{query.error.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={query.refetch}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </EmptyContent>
      </Empty>
    )
  if (query.isLoading) return <Skeleton className="h-40 w-full" />
  const orders = filterPosOrdersBySession(query.rows, scope.sessionId).filter((order) =>
    inPosScope(order, scope),
  )
  const partial = query.hasNextPage || !posSessionCoverage(orders, orderIds, orderCount)
  const buckets = posHourlySales(orders, scope)
  const active = buckets?.find(({ hour }) => hour === selected)
  const display = (amount: number | null) =>
    amount != null && currencyId && codeFor(currencyId) ? money(amount, currencyId) : "—"
  const label = t("operationalWorkspaces.p2.pos.hourly", { defaultValue: "Paid tickets by hour (UTC)" })
  return (
    <>
      {partial && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("operationalWorkspaces.p2.pos.partial", { defaultValue: "Loaded pages only" })}
        </p>
      )}
      {buckets == null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("operationalWorkspaces.p2.pos.unknown", {
            defaultValue: "Some tickets could not be verified for hourly sales.",
          })}
        </p>
      ) : (
        buckets.length > 0 && (
          <details
            className="rounded-(--panel-radius) border px-3"
            data-testid="pos-hourly-sales"
            open={hourlyOpen}
            onToggle={(event) => setHourlyOpen(event.currentTarget.open)}
          >
            <summary className="cursor-pointer py-2 text-sm font-medium">{label}</summary>
            <Table viewportLabel={label}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("operationalWorkspaces.p2.pos.hour", { defaultValue: "Hour" })}</TableHead>
                  <TableHead className="text-right">
                    {t("operationalWorkspaces.p2.pos.tickets", { defaultValue: "Tickets" })}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("operationalWorkspaces.p2.pos.lines", { defaultValue: "Lines per ticket" })}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("operationalWorkspaces.p2.pos.sales", { defaultValue: "Sales" })}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("operationalWorkspaces.p2.pos.average", { defaultValue: "Average ticket" })}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {buckets.map(({ hour, sales, tickets, lines }) => (
                  <TableRow key={hour}>
                    <TableCell>
                      <Button
                        type="button"
                        size="sm"
                        variant={active?.hour === hour ? "secondary" : "link"}
                        aria-pressed={active?.hour === hour}
                        onClick={() => setSelected(active?.hour === hour ? null : hour)}
                      >
                        {hour.replace("T", " ")}:00
                      </Button>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{tickets.length}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {lines == null
                        ? "—"
                        : (lines / tickets.length).toLocaleString(locale, { maximumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{display(sales)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {display(sales == null ? null : sales / tickets.length)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        )
      )}
      {showHourly && buckets?.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("operationalWorkspaces.p2.pos.noSales", {
            defaultValue: "No paid tickets in the loaded orders.",
          })}
        </p>
      )}
      {active && (
        <Button type="button" variant="outline" size="sm" onClick={() => setSelected(null)}>
          {t("operationalWorkspaces.p2.pos.clear", { defaultValue: "Clear hour filter" })} ·{" "}
          {active.hour.replace("T", " ")}:00 UTC
        </Button>
      )}
      <EntityView
        config={posOrdersTableConfig(t)}
        data={(active?.tickets ?? orders).map((order) => ({ ...posOrderDisplayRow(order), currencyId }))}
      />
      {query.hasNextPage ? (
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetchingNextPage}
            data-testid="pos-session-orders-load-more"
            onClick={query.fetchNextPage}
          >
            {query.isFetchingNextPage
              ? t("common.loading", { defaultValue: "Loading..." })
              : t("pos.orders.loadMore", { defaultValue: "Load more" })}
          </Button>
          {orders.length === 0 ? (
            <span className="text-sm text-muted-foreground">
              {t("pos.orders.loadMoreHint", {
                defaultValue: "No orders for this session in the pages loaded so far.",
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
