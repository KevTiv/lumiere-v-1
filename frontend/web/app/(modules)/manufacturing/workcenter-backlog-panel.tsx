"use client"

import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { ErpDataGrid } from "@lumiere/ui/entity-views/erp-data-grid"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { OrderLinks } from "./production-order-links"
import { workcenterBacklog, type WorkcenterSources } from "./workcenter-backlog"

export function WorkcenterBacklogPanel({
  state,
  sources,
}: {
  state: ModuleDataState
  sources: WorkcenterSources
}) {
  const { t, i18n } = useTranslation()
  const title = t("operationalWorkspaces.p2.manufacturing.backlog", { defaultValue: "Work center backlog" })
  if (state.status === "loading") return <Skeleton className="h-20 w-full" aria-label={title} />
  if (state.status !== "ready") return <ModuleDataNotice state={state} />
  const rows = workcenterBacklog(sources)
  const format = new Intl.NumberFormat(formattingLocale(i18n.language), { maximumFractionDigits: 2 })
  return (
    <section
      className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm"
      aria-label={title}
      data-testid="workcenter-backlog"
    >
      <h2 className="font-semibold">{title}</h2>
      <p className="text-muted-foreground">
        {t("operationalWorkspaces.p2.manufacturing.backlogHint", {
          defaultValue:
            "Planned minutes include pending and ready work on released orders. Work in progress is counted separately.",
        })}
      </p>
      {!rows ? (
        <p role="status">
          {t("operationalWorkspaces.p2.manufacturing.incomplete", {
            defaultValue: "Work orders could not be matched to the current production plan.",
          })}
        </p>
      ) : (
        <ErpDataGrid
          rows={rows}
          getRowId={(row) => row.id}
          viewportLabel={title}
          pagination
          emptyState={
            <p className="px-(--panel-padding) py-(--item-padding) text-muted-foreground">
              {t("operationalWorkspaces.p2.manufacturing.noWork", {
                defaultValue: "No unfinished work on released orders.",
              })}
            </p>
          }
          columns={[
            {
              id: "center",
              kind: "identity",
              header: t("manufacturing.workOrders.columns.workcenterId"),
              render: ({ center }) => center,
            },
            {
              id: "minutes",
              kind: "quantity",
              header: t("manufacturing.workOrders.columns.durationExpected"),
              render: ({ minutes }) => (minutes == null ? "—" : format.format(minutes)),
            },
            {
              id: "pending",
              kind: "quantity",
              header: t("manufacturing.workOrders.states.Pending"),
              render: ({ pending }) => pending,
            },
            {
              id: "ready",
              kind: "quantity",
              header: t("manufacturing.workOrders.states.Ready"),
              render: ({ ready }) => ready,
            },
            {
              id: "progress",
              kind: "quantity",
              header: t("manufacturing.workOrders.states.Progress"),
              render: ({ progress }) => progress,
            },
            {
              id: "orders",
              header: t("operationalWorkspaces.p2.manufacturing.orders", { defaultValue: "Affected orders" }),
              render: ({ orders }) => <OrderLinks tab="workorders" ids={[...orders]} />,
            },
          ]}
        />
      )}
    </section>
  )
}
