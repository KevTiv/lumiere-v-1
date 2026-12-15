"use client"

import Link from "next/link"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { useTranslation } from "@lumiere/i18n"
import { OperationalFollowups, useOperationalDay } from "../../../components/operational-followups"
import type { CompanyScope } from "../../../components/operational-followups-model"
import { absenceCalendar } from "./absence-calendar"

export function AbsenceCalendarPanel({
  scope,
  employees,
  leaves,
}: {
  scope: CompanyScope
  employees: readonly RowValueMap[]
  leaves: readonly RowValueMap[]
}) {
  const { t } = useTranslation()
  const today = useOperationalDay()
  const calendar = absenceCalendar(leaves, employees, scope, today)
  return (
    <OperationalFollowups
      title={t("operationalWorkspaces.p3.absences", { defaultValue: "Approved absences" })}
      groups={[
        {
          id: "current",
          label: t("operationalWorkspaces.p3.today", { defaultValue: "Today" }),
          rows: calendar.current,
        },
        {
          id: "upcoming",
          label: t("operationalWorkspaces.p3.fortnight", { defaultValue: "Starting in the next 14 days" }),
          rows: calendar.upcoming,
        },
      ]}
      note={t("operationalWorkspaces.p3.absenceBasis", {
        defaultValue: "Loaded approved leave requests · UTC dates",
      })}
      renderRow={(row) => (
        <>
          <Link
            href={moduleTabHref("hr", "leaves", { id: row.id })}
            className="min-w-0 flex-1 basis-32 wrap-anywhere underline-offset-4 hover:underline"
          >
            {row.employee}
          </Link>
          <span className="text-muted-foreground tabular-nums">
            {row.from} – {row.to}
          </span>
        </>
      )}
    />
  )
}
