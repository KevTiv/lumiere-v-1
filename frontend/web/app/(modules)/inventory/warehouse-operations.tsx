"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useMemo, useState } from "react"
import { useOperationalDay } from "../../../components/operational-followups"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@lumiere/ui/components/table"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { resolveModuleHistoryFilter } from "@lumiere/ui/lib/module-history-filter"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope as WarehouseScope,
} from "./use-availability-source"
import {
  COVER_DAYS,
  stockCoverage,
  tasks,
  warehouseWorkload,
  type HandlingTask,
} from "./warehouse-operations-model"

type ScheduleProps = WarehouseScope & { openTransferHref: (row: { id: string }) => string | undefined }
const linkClass =
  "inline-flex min-w-0 items-center text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11"

function SourceStatus({ state }: { state: ModuleDataState }) {
  const { t } = useTranslation()
  if (state.status === "loading") return <Skeleton className="h-24" />
  if (state.status === "partial")
    return (
      <ModuleDataNotice
        state={{
          ...state,
          message: t("operationalWorkspaces.warehouse.partial", {
            defaultValue: "The source is incomplete. Refresh to check all records.",
          }),
        }}
      />
    )
  return <ModuleDataNotice state={state} />
}

function Schedule({ title, openTransferHref, ...scope }: ScheduleProps & { title: string }) {
  const { t } = useTranslation()
  const transfers = useAvailabilitySource("stock-pickings", scope)
  const locations = useAvailabilitySource("stock-locations", scope)
  const status = availabilitySourceState([transfers, locations])
  const params = useSearchParams()
  const timeZone = params.get("periodTimeZone") ?? "UTC"
  const period = params.get("period")
  const today = useOperationalDay()
  const [selected, select] = useState<{ key: string; task: HandlingTask } | null>(null)
  const result = useMemo(() => {
    if (status.status !== "ready" || !transfers.data || !locations.data) return null
    const filter = resolveModuleHistoryFilter("warehouse", "transfers", period ?? "all", {
      timeZone,
      field: { tabId: "transfers", dateField: "scheduledDate" },
    })
    if (filter.status !== "active") return null
    return warehouseWorkload(
      { companyId: scope.companyId, organizationId: scope.organizationId },
      transfers.data.rows,
      locations.data.rows,
      timeZone,
      period ? filter.bounds : undefined,
    )
  }, [
    status.status,
    transfers.data,
    locations.data,
    period,
    timeZone,
    today,
    scope.organizationId,
    scope.companyId,
  ])
  const pager = usePagedRows(result?.groups ?? [], result, 7)
  const group = selected && pager.pageRows.find((row) => row.key === selected.key)
  const labels = {
    receive: t("operationalWorkspaces.warehouse.inbound", { defaultValue: "Receive" }),
    deliver: t("operationalWorkspaces.warehouse.outbound", { defaultValue: "Dispatch" }),
    internal: t("operationalWorkspaces.warehouse.internal", { defaultValue: "Internal" }),
  }
  const undated = t("operationalWorkspaces.warehouse.undated", { defaultValue: "No confirmed date" })
  const highest = useMemo(
    () => result?.groups.reduce((n, row) => Math.max(n, ...tasks.map((task) => row[task].length)), 1) ?? 1,
    [result],
  )
  if (status.status !== "ready" || !result)
    return (
      <SourceStatus state={result === null && status.status === "ready" ? { status: "error" } : status} />
    )
  return (
    <section aria-label={title} className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <h3 className={workspaceStyles.sectionTitle}>{title}</h3>
      <p className="text-xs text-muted-foreground">
        {t("operationalWorkspaces.warehouse.scheduleHint", {
          defaultValue: "Open transfers by scheduled day ({{zone}}). Select a count to review the pickings.",
          zone: timeZone,
        })}
      </p>
      {result.incomplete && (
        <p role="status">
          {t("operationalWorkspaces.warehouse.missingRoutes", {
            defaultValue: "Transfers without a verified route, status or date may be missing.",
          })}
        </p>
      )}
      {!result.groups.length ? (
        <p>
          {t("operationalWorkspaces.warehouse.emptySchedule", {
            defaultValue: "No matching open transfers.",
          })}
        </p>
      ) : (
        <Table pagination={false} viewportLabel={title}>
          <TableHeader>
            <TableRow>
              <TableHead>
                {t("operationalWorkspaces.warehouse.daySite", { defaultValue: "Day and location" })}
              </TableHead>
              {tasks.map((task) => (
                <TableHead key={task} className="text-right">
                  {labels[task]}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {pager.pageRows.map((row) => (
              <TableRow key={row.key}>
                <TableCell>
                  {row.day ?? undated}
                  <span className="block text-xs text-muted-foreground">{row.location}</span>
                </TableCell>
                {tasks.map((task) => {
                  const count = row[task].length
                  const active = selected?.key === row.key && selected.task === task
                  return (
                    <TableCell key={task} className="text-right tabular-nums">
                      {count ? (
                        <Button
                          size="sm"
                          variant={active ? "default" : "ghost"}
                          className="min-w-11"
                          type="button"
                          aria-pressed={active}
                          aria-label={[row.day ?? undated, row.location, labels[task], count].join(" · ")}
                          style={
                            active
                              ? undefined
                              : {
                                  backgroundColor:
                                    "color-mix(in srgb, var(--primary) " +
                                    (8 + (18 * count) / highest) +
                                    "%, transparent)",
                                }
                          }
                          onClick={() => select(active ? null : { key: row.key, task })}
                        >
                          {count}
                        </Button>
                      ) : (
                        <span className="inline-block w-11 text-center text-muted-foreground">0</span>
                      )}
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <TablePager {...pager} />
      {group && selected && (
        <div aria-live="polite">
          <h4 className="font-semibold">
            {[group.day ?? undated, group.location, labels[selected.task]].join(" · ")}
          </h4>
          <Table bounded viewportLabel={labels[selected.task]}>
            <TableBody>
              {group[selected.task].map((item) => {
                const href = openTransferHref({ id: item.id })
                return (
                  <TableRow key={item.id}>
                    <TableCell>
                      {href ? (
                        <Link prefetch={false} className={linkClass} href={href}>
                          {item.reference}
                        </Link>
                      ) : (
                        item.reference
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {item.ready
                        ? t("operationalWorkspaces.warehouse.ready", { defaultValue: "Ready" })
                        : t("operationalWorkspaces.warehouse.waiting", { defaultValue: "Waiting" })}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}

function Coverage({ title, ...scope }: WarehouseScope & { title: string }) {
  const { t, i18n } = useTranslation()
  const { checkPermission } = useRBAC()
  const locations = useAvailabilitySource("stock-locations", scope)
  const quants = useAvailabilitySource("stock-quants", scope)
  const moves = useAvailabilitySource("stock-moves", scope)
  const warehouses = useAvailabilitySource("warehouses", scope)
  const products = useAvailabilitySource("products", scope)
  const units = useAvailabilitySource("uoms", scope)
  const canReadLots = checkPermission("stock_production_lot", "read").allowed
  const lots = useAvailabilitySource("stock-production-lots", scope, canReadLots)
  const status = availabilitySourceState([locations, quants, moves, warehouses, products, units])
  const verifiedLots =
    canReadLots && availabilitySourceState([lots]).status === "ready" ? lots.data : undefined
  const today = useOperationalDay()
  const [threshold, setThreshold] = useState(0)
  const result = useMemo(() => {
    if (
      status.status !== "ready" ||
      !locations.data ||
      !quants.data ||
      !moves.data ||
      !warehouses.data ||
      !products.data ||
      !units.data
    )
      return null
    return stockCoverage(
      { companyId: scope.companyId, organizationId: scope.organizationId },
      {
        locations: locations.data.rows,
        quants: quants.data.rows,
        moves: moves.data.rows,
        warehouses: warehouses.data.rows,
        products: products.data.rows,
        units: units.data.rows,
        lots: verifiedLots?.rows ?? [],
      },
      today,
    )
  }, [
    scope.companyId,
    scope.organizationId,
    today,
    status.status,
    locations.data,
    quants.data,
    moves.data,
    warehouses.data,
    products.data,
    units.data,
    verifiedLots,
  ])
  const rows = useMemo(
    () =>
      result?.positions.filter(
        (position) =>
          !threshold ||
          (position.last && Date.parse(position.last.date) <= Date.parse(today) - threshold * 86_400_000),
      ) ?? [],
    [result, today, threshold],
  )
  const pager = usePagedRows(rows, rows, 7)
  if (status.status !== "ready" || !result)
    return <SourceStatus state={status.status === "ready" ? { status: "error" } : status} />
  const numbers = new Intl.NumberFormat(formattingLocale(i18n.resolvedLanguage), { maximumFractionDigits: 3 })
  function evidence(tab: "stock" | "stock-moves", ids: string[], label: string) {
    const href = (id: string) => moduleTabHref("warehouse", tab, { id }) + "&companyId=" + scope.companyId
    if (!ids.length) return label
    if (ids.length === 1)
      return (
        <Link prefetch={false} className={linkClass} href={href(ids[0]!)}>
          {label}
        </Link>
      )
    return (
      <details>
        <summary className="cursor-pointer pointer-coarse:min-h-11">{label}</summary>
        <div className="flex max-h-36 max-w-48 flex-wrap justify-end gap-x-2 overflow-auto">
          {ids.map((key) => (
            <Link key={key} prefetch={false} className={linkClass} href={href(key)}>
              #{key}
            </Link>
          ))}
        </div>
      </details>
    )
  }
  return (
    <section aria-label={title} className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={workspaceStyles.sectionTitle}>{title}</h3>
        <div className="flex flex-wrap gap-1">
          {[0, 30, 60, 90].map((days) => (
            <Button
              variant={threshold === days ? "secondary" : "ghost"}
              size="sm"
              key={days}
              type="button"
              aria-pressed={threshold === days}
              onClick={() => setThreshold(days)}
            >
              {days
                ? t("operationalWorkspaces.warehouse.idle", { defaultValue: "Idle ≥ {{days}} days", days })
                : t("operationalWorkspaces.warehouse.all", { defaultValue: "All" })}
            </Button>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("operationalWorkspaces.warehouse.coverHint", {
          defaultValue:
            "As of {{today}} UTC. Cover uses free stock and average daily customer and production issues over the previous {{days}} full days. Internal moves only affect activity.",
          today,
          days: COVER_DAYS,
        })}
      </p>
      {result.incomplete && (
        <p role="status">
          {t("operationalWorkspaces.warehouse.incompleteCoverage", {
            defaultValue:
              "Some stock or movement records could not be verified. Only confirmed figures are shown.",
          })}
        </p>
      )}
      {!rows.length ? (
        <p>
          {t("operationalWorkspaces.warehouse.emptyStock", { defaultValue: "No matching stock positions." })}
        </p>
      ) : (
        <Table pagination={false} viewportLabel={title}>
          <TableHeader>
            <TableRow>
              <TableHead>
                {t("operationalWorkspaces.warehouse.position", { defaultValue: "Product and location" })}
              </TableHead>
              <TableHead className="text-right">
                {t("operationalWorkspaces.warehouse.available", { defaultValue: "Free" })}
              </TableHead>
              <TableHead className="text-right">
                {t("operationalWorkspaces.warehouse.issued", { defaultValue: "Issued" })}
              </TableHead>
              <TableHead className="text-right">
                {t("operationalWorkspaces.warehouse.days", { defaultValue: "Days of cover" })}
              </TableHead>
              <TableHead>
                {t("operationalWorkspaces.warehouse.last", { defaultValue: "Last movement" })}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pager.pageRows.map((row) => (
              <TableRow key={row.key}>
                <TableCell>
                  {row.product}
                  <span className="block text-xs text-muted-foreground">{row.location}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {evidence("stock", row.quantIds, numbers.format(row.available) + " " + row.unit)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.consumed === null
                    ? "—"
                    : evidence("stock-moves", row.issues, numbers.format(row.consumed) + " " + row.unit)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {row.days === null ? "—" : numbers.format(row.days)}
                </TableCell>
                <TableCell>
                  {row.last ? evidence("stock-moves", [row.last.id], row.last.date) : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <TablePager {...pager} />
      <p className="text-xs text-muted-foreground">
        {t("operationalWorkspaces.warehouse.noRate", {
          defaultValue:
            "Cover needs a full 30 days of history and positive usage. No rate is shown for missing or zero usage.",
        })}
      </p>
    </section>
  )
}

/** Queries mount only when the operator opens or places a panel. */
export function useWarehouseOperationsSections({
  organizationId,
  companyId,
  openTransferHref,
}: ScheduleProps) {
  const { t } = useTranslation()
  const { permissionsReady, checkPermission } = useRBAC()
  return useMemo(() => {
    const canRead = (...resources: string[]) =>
      permissionsReady === true && resources.every((resource) => checkPermission(resource, "read").allowed)
    const scheduleTitle = t("operationalWorkspaces.warehouse.schedule", { defaultValue: "Picking workload" })
    const stockTitle = t("operationalWorkspaces.warehouse.coverage", {
      defaultValue: "Stock cover and inactivity",
    })
    return {
      schedule: canRead("stock_picking", "stock_location")
        ? [
            createPageContentSection({
              id: "warehouse-picking-workload",
              title: scheduleTitle,
              shortcut: scheduleTitle,
              content: (
                <Schedule
                  key={String(organizationId) + "/" + String(companyId)}
                  title={scheduleTitle}
                  organizationId={organizationId}
                  companyId={companyId}
                  openTransferHref={openTransferHref}
                />
              ),
            }),
          ]
        : [],
      stock: canRead("stock_quant", "stock_move", "stock_location", "warehouse", "product", "uom")
        ? [
            createPageContentSection({
              id: "warehouse-stock-cover",
              title: stockTitle,
              shortcut: stockTitle,
              content: <Coverage title={stockTitle} organizationId={organizationId} companyId={companyId} />,
            }),
          ]
        : [],
    }
  }, [organizationId, companyId, openTransferHref, t, permissionsReady, checkPermission])
}
