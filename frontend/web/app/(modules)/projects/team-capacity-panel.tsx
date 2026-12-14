"use client"

import Link from "next/link"
import { projectRecordPageHref } from "@lumiere/erp-shared/record-links"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { useTranslation } from "@lumiere/i18n"
import { useResourceCapacityByEmployee } from "@lumiere/query-hooks/hooks/projects"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { OperationalFollowups } from "../../../components/operational-followups"
import type { CompanyScope } from "../../../components/operational-followups-model"
import { reassignmentPreview, teamCapacity } from "./team-capacity"

const dateLabel = (ms: number) => new Date(ms).toISOString().slice(0, 10)

interface Props {
  scope: CompanyScope
  employees: readonly RowValueMap[]
  snapshots: readonly RowValueMap[]
  allocations?: readonly RowValueMap[]
  projects?: readonly RowValueMap[]
}

/** Mounted only on an authorised, explicitly placed HR insight. */
export function HrCapacityPanel({ scope, employees }: Pick<Props, "scope" | "employees">) {
  const read = moduleCollection(useResourceCapacityByEmployee(scope.organizationId))
  if (read.state.status !== "ready") return <ModuleDataNotice state={read.state} />
  return <TeamCapacityPanel scope={scope} employees={employees} snapshots={read.rows} />
}

export function TeamCapacityPanel(props: Props) {
  const { t, i18n } = useTranslation()
  const work = teamCapacity(props, props.scope)
  const hours = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 })
  return (
    <OperationalFollowups
      title={t("operationalWorkspaces.p3.capacity", { defaultValue: "Team capacity" })}
      groups={[
        {
          id: "over",
          label: t("operationalWorkspaces.p3.over", { defaultValue: "Overbooked" }),
          rows: work.overloaded,
        },
        {
          id: "free",
          label: t("operationalWorkspaces.p3.free", { defaultValue: "Available" }),
          rows: work.available,
        },
        {
          id: "booked",
          label: t("operationalWorkspaces.p3.booked", { defaultValue: "Fully booked" }),
          rows: work.booked,
        },
      ]}
      note={t("operationalWorkspaces.p3.remaining", {
        defaultValue: "Remaining hours per loaded snapshot after leave, bookings and logged time.",
      })}
      renderRow={(row) => (
        <>
          <div className="min-w-0 flex-1 basis-36 wrap-anywhere">
            <span>{row.employee}</span>
            <p className="text-xs text-muted-foreground">
              {row.start && row.end && row.end >= row.start
                ? dateLabel(row.start) + " – " + dateLabel(row.end)
                : t("operationalWorkspaces.p3.noPeriod", { defaultValue: "Period unavailable" })}
            </p>
          </div>
          {row.capacity != null && (
            <span aria-hidden="true" className="h-2 w-24 overflow-hidden rounded bg-muted">
              <span
                className={row.remaining < 0 ? "block h-full bg-destructive" : "block h-full bg-primary"}
                style={{ width: Math.min(100, (Math.abs(row.remaining) / row.capacity) * 100) + "%" }}
              />
            </span>
          )}
          <span
            className={
              row.remaining < 0
                ? "rounded bg-destructive/10 px-2 py-1 font-medium tabular-nums text-destructive"
                : "tabular-nums"
            }
          >
            {hours.format(row.remaining)}
            {row.capacity != null && " / " + hours.format(row.capacity)} h
          </span>
          {row.remaining < 0 && row.bookings.length > 0 && (
            <CapacityPreview preview={reassignmentPreview(row, work)} hours={hours} />
          )}
          {row.bookings.length > 0 && (
            <details className="w-full">
              <summary className="cursor-pointer text-sm">
                {t("operationalWorkspaces.p3.bookings", { defaultValue: "View overlapping bookings" })}
              </summary>
              <ul className="divide-y">
                {row.bookings.map((booking) => (
                  <li key={booking.id} className="flex flex-wrap justify-between gap-2 py-1">
                    <Link
                      className="wrap-anywhere underline"
                      href={projectRecordPageHref(booking.projectId) + "?companyId=" + props.scope.companyId}
                    >
                      {booking.project}
                    </Link>
                    <span className="text-muted-foreground">
                      {dateLabel(booking.from)} – {dateLabel(booking.to)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    />
  )
}

function CapacityPreview({
  preview,
  hours,
}: {
  preview: ReturnType<typeof reassignmentPreview>
  hours: Intl.NumberFormat
}) {
  const { t } = useTranslation()
  return (
    <details className="w-full">
      <summary className="cursor-pointer text-sm">{t("operationalWorkspaces.reviewDraft.capacity")}</summary>
      <p>
        {preview
          ? t("operationalWorkspaces.reviewDraft.capacityChange", {
              employee: preview.employee,
              hours: hours.format(preview.hours),
              remaining: hours.format(preview.remaining),
            })
          : t("operationalWorkspaces.reviewDraft.capacityNone")}
      </p>
      <p className="text-xs text-muted-foreground">{t("operationalWorkspaces.reviewDraft.capacityHint")}</p>
    </details>
  )
}
