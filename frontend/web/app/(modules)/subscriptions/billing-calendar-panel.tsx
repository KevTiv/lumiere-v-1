"use client"

import Link from "next/link"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { useTranslation } from "@lumiere/i18n"
import { OperationalFollowups, useOperationalDay } from "../../../components/operational-followups"
import type { CompanyScope } from "../../../components/operational-followups-model"
import { billingCalendar, contractTotals } from "./billing-calendar"

export function BillingCalendarPanel({
  scope,
  rows,
  currencies,
  locale,
}: {
  scope: CompanyScope
  rows: readonly RowValueMap[]
  currencies: ReadonlyMap<string, string>
  locale?: string
}) {
  const { t } = useTranslation()
  const today = useOperationalDay()
  const due = billingCalendar(rows, scope, currencies, today)
  const format = (currency: string, value: number) =>
    new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(value)
  return (
    <OperationalFollowups
      title={t("operationalWorkspaces.p3.calendar", { defaultValue: "Billing calendar" })}
      groups={[
        {
          id: "past",
          label: t("operationalWorkspaces.p3.past", { defaultValue: "Past billing date" }),
          rows: due.past,
        },
        {
          id: "upcoming",
          label: t("operationalWorkspaces.p3.upcoming", { defaultValue: "Next 30 days" }),
          rows: due.upcoming,
        },
        {
          id: "risk",
          label: t("operationalWorkspaces.p3.risk", { defaultValue: "At risk" }),
          rows: due.risk,
        },
      ]}
      note={t("operationalWorkspaces.p3.basis", {
        defaultValue:
          "Loaded active contracts · Next invoice date in UTC · Contract amounts before collection",
      })}
      summary={(rows) => {
        const totals = contractTotals(rows)
        return (
          totals && (
            <p className="font-medium tabular-nums">
              {[...totals].map(([code, value]) => format(code, value)).join(" · ")}
            </p>
          )
        )
      }}
      renderRow={(row) => (
        <>
          <time dateTime={row.date} className="tabular-nums text-muted-foreground">
            {row.date}
          </time>
          <Link
            href={"/subscriptions/" + row.id + "?tab=billing"}
            className="min-w-0 flex-1 basis-32 wrap-anywhere underline-offset-4 hover:underline"
          >
            {row.code}
          </Link>
          <span className="tabular-nums">
            {row.contract ? format(row.contract.currency, row.contract.amount) : "—"}
          </span>
        </>
      )}
    />
  )
}
