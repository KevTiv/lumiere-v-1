import { useState } from "react"
import Link from "next/link"
import { invoiceRecordPageHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { projectPaymentTiming, type buildAccountantInsights } from "./accountant-insights-model"

type PreviewProps = {
  model: ReturnType<typeof buildAccountantInsights>
  money: (amount: number) => string
  date: (value: number) => string
}

export function PaymentTimingPreview({ model, money, date }: PreviewProps) {
  const { t } = useTranslation()
  const [delay, setDelay] = useState(0)
  const [open, setOpen] = useState(false)
  const preview = open ? projectPaymentTiming(model, delay) : null
  const pager = usePagedRows(preview?.entries ?? [], delay, 6)
  if (!model.aging.value) return null
  return (
    <details
      className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding) text-sm`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium pointer-coarse:min-h-11">
        {t("operationalWorkspaces.p1.paymentTiming", {
          defaultValue: "30-day cash outlook · What if customers pay late?",
        })}
      </summary>
      <p className={`${workspaceStyles.sectionDescription} my-2`}>
        {t("operationalWorkspaces.p1.timingBasis", {
          defaultValue:
            "Open invoices and bills due in the 30 days starting {{date}}. Excludes overdue and undated items. Only customer payments move in this preview.",
          date: date(model.asOfMs),
        })}
      </p>
      <div className={workspaceStyles.actions}>
        {[0, 7, 14, 30].map((days) => (
          <Button
            key={days}
            type="button"
            size="sm"
            variant={days === delay ? "default" : "outline"}
            aria-pressed={days === delay}
            onClick={() => setDelay(days)}
          >
            {days === 0
              ? t("operationalWorkspaces.p1.onTime", { defaultValue: "On time" })
              : t("operationalWorkspaces.p1.delay", { defaultValue: "{{days}} days late", days })}
          </Button>
        ))}
      </div>
      {!preview ? (
        <p role="status">{t("accounting.insights.partial")}</p>
      ) : (
        <>
          <dl className="my-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-live="polite">
            {(
              [
                [
                  t("operationalWorkspaces.p1.receiptsDue", { defaultValue: "Invoices due" }),
                  preview.receipts,
                ],
                [t("operationalWorkspaces.p1.paymentsDue", { defaultValue: "Bills due" }), preview.payments],
                [t("operationalWorkspaces.p1.onTimeNet", { defaultValue: "Net on time" }), preview.baseline],
                [
                  t("operationalWorkspaces.p1.scenarioNet", { defaultValue: "Projected net" }),
                  preview.scenario,
                ],
              ] as const
            ).map(([label, amount]) => (
              <div key={label}>
                <dt className={workspaceStyles.sectionDescription}>{label}</dt>
                <dd className={workspaceStyles.metricValue}>{money(amount)}</dd>
              </div>
            ))}
          </dl>
          {preview.projectedBalance != null && model.cash.value && (
            <p className="my-2 text-sm" role="status">
              {t("operationalWorkspaces.p1.scenarioBalance", {
                defaultValue: "Bank balance {{opening}} through {{date}} plus projected net = {{closing}}",
                opening: money(model.cash.value.position),
                date: date(model.cash.value.asOfMs),
                closing: money(preview.projectedBalance),
              })}
            </p>
          )}
          <ul className="divide-y border-t">
            {pager.pageRows.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <Link
                  className="break-all font-medium text-primary hover:underline"
                  href={invoiceRecordPageHref(entry.id)}
                >
                  {entry.name ?? `#${entry.id}`}
                </Link>
                <span className="text-muted-foreground">
                  {date(entry.due)} ·{" "}
                  {entry.side === "invoices"
                    ? t("accounting.insights.invoices")
                    : t("accounting.insights.bills")}
                  {entry.delayed &&
                    ` · ${t("operationalWorkspaces.p1.deferred", { defaultValue: "Beyond 30 days" })}`}
                </span>
                <span className="tabular-nums">{money(entry.residual)}</span>
              </li>
            ))}
          </ul>
          <TablePager {...pager} />
        </>
      )}
    </details>
  )
}
