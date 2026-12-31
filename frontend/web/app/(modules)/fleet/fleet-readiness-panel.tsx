"use client"

import Link from "next/link"
import { fleetVehicleHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { useCurrencyFormat } from "@lumiere/ui"
import { ErpDataGrid } from "@lumiere/ui/entity-views/erp-data-grid"
import { mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { inspectionLabels, vehicleStatusLabels, vehicleStatusValue } from "@lumiere/ui/lib/fleet-state"
import { fleetReadiness } from "./fleet-readiness"
import { fleetVehicleChoiceLabel } from "./fleet-workspace"
import type { useFleetWorkspace } from "./use-fleet-workspace"

export function FleetReadinessPanel({ workspace }: { workspace: ReturnType<typeof useFleetWorkspace> }) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const { states, vehicles, serviceRecords, inspections } = workspace
  const title = t("operationalWorkspaces.p2.fleet.title", { defaultValue: "Inspections and service costs" })
  const state = mergeModuleStates([workspace.scopeState, states.vehicles, states.service, states.inspections])
  if (state.status === "loading") return <Skeleton className="h-20 w-full" aria-label={title} />
  if (state.status !== "ready") return <ModuleDataNotice state={state} />
  const rows = fleetReadiness(vehicles, serviceRecords, inspections)
  const statuses = vehicleStatusLabels(t)
  const outcomes = inspectionLabels(t)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  const link = "text-primary underline-offset-4 hover:underline"
  return (
    <section className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="fleet-readiness">
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">
        {t("operationalWorkspaces.p2.fleet.explanation", {
          defaultValue:
            "Latest service charge divided by distance since the previous service. Missing evidence is shown as a dash.",
        })}
      </p>
      <ErpDataGrid
        rows={rows}
        getRowId={(row) => row.id}
        viewportLabel={title}
        pagination
        emptyState={<p className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">{t("fleet.empty")}</p>}
        columns={[
          {
            id: "vehicle",
            header: t("fleet.subtitle"),
            kind: "identity",
            render: ({ vehicle, id }) => (
              <Link prefetch={false} href={fleetVehicleHref(id)} className={link}>
                {fleetVehicleChoiceLabel(vehicle)}
              </Link>
            ),
          },
          {
            id: "status",
            header: t("fleet.table.status"),
            kind: "status",
            render: ({ vehicle }) => {
              const status = vehicleStatusValue(vehicle.status)
              return status ? statuses[status] : "—"
            },
          },
          {
            id: "inspection",
            header: t("operationalWorkspaces.p2.fleet.inspection", { defaultValue: "Last inspection" }),
            render: ({ id, inspection, outcome, attention }) =>
              inspection ? (
                <Link
                  prefetch={false}
                  href={`${fleetVehicleHref(id, "inspections")}&record=${inspection.id}`}
                  className={`${link} ${attention ? "font-medium text-destructive" : ""}`}
                >
                  {date.format(inspection.date)} ·{" "}
                  {outcome ? outcomes[outcome] : "—"}
                </Link>
              ) : (
                "—"
              ),
          },
          {
            id: "service",
            header: t("operationalWorkspaces.p2.fleet.interval", { defaultValue: "Service interval" }),
            render: ({ id, previous, last }) =>
              !last ? (
                "—"
              ) : (
                <>
                  {previous && (
                    <>
                      <Link
                        prefetch={false}
                        className={link}
                        href={`${fleetVehicleHref(id, "service")}&record=${previous.id}`}
                      >
                        {date.format(previous.date)}
                      </Link>{" "}
                      →{" "}
                    </>
                  )}
                  <Link
                    prefetch={false}
                    className={link}
                    href={`${fleetVehicleHref(id, "service")}&record=${last.id}`}
                  >
                    {date.format(last.date)}
                  </Link>
                </>
              ),
          },
          {
            id: "rate",
            header: t("operationalWorkspaces.p2.fleet.rate", { defaultValue: "Service cost / km" }),
            kind: "money",
            render: ({ rate }) =>
              rate && states.currencies.status === "ready" ? (
                <>
                  {rate.perKm.toLocaleString(locale, { maximumSignificantDigits: 5 })} {rate.currency}
                  <div className="text-xs text-muted-foreground">
                    {rate.charge.toLocaleString(locale)} {rate.currency} / {rate.km.toLocaleString(locale)} km
                  </div>
                </>
              ) : (
                "—"
              ),
          },
        ]}
      />
    </section>
  )
}
