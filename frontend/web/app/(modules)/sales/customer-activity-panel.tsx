import { useState } from "react"
import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { useCurrencyFormat } from "@lumiere/ui/lib/currency-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import type { customerActivity } from "./customer-activity"

interface Props {
  model: ReturnType<typeof customerActivity>
  companyId: bigint
  canReadLines: boolean
  orderHref: (order: { id: string }) => string | undefined
}

export function CustomerActivityPanel(props: Props) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const [delays, setDelays] = useState(false)
  const { model } = props
  const showDelays = delays && props.canReadLines
  const repeats = usePagedRows(model?.repeats ?? [], props.companyId, 6)
  const late = usePagedRows(model?.overdue ?? [], props.companyId, 6)
  if (!model) return <p role="status">{t("common.recordsUnavailable")}</p>
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: model.timeZone })
  function orderLink(id: string, at: number) {
    const href = props.orderHref({ id })
    const label = `#${id} · ${date.format(at)}`
    return href ? (
      <Link className="text-primary hover:underline" href={href}>
        {label}
      </Link>
    ) : (
      label
    )
  }
  const page = showDelays ? late : repeats
  return (
    <section className={`${workspaceStyles.surface} min-w-0 space-y-3 p-(--panel-padding) text-sm`}>
      <div className={workspaceStyles.actions}>
        <Button
          type="button"
          size="sm"
          variant={!showDelays ? "default" : "outline"}
          aria-pressed={!showDelays}
          onClick={() => setDelays(false)}
        >
          {t("operationalWorkspaces.p1.repeats", { defaultValue: "Repeat customers" })} · {repeats.total}
        </Button>
        {props.canReadLines && (
          <Button
            type="button"
            size="sm"
            variant={showDelays ? "default" : "outline"}
            aria-pressed={showDelays}
            onClick={() => setDelays(true)}
          >
            {t("operationalWorkspaces.p1.overdue", { defaultValue: "Overdue deliveries" })} · {late.total}
          </Button>
        )}
      </div>
      <p className={workspaceStyles.sectionDescription}>
        {showDelays
          ? t("operationalWorkspaces.p1.deliveryBasis", {
              defaultValue:
                "Loaded confirmed orders in this period with a past commitment date and outstanding goods. Dates show the delivery deadline.",
            })
          : t("operationalWorkspaces.p1.repeatBasis", {
              defaultValue:
                "Latest two confirmed orders per customer and calendar days between them. Based on loaded orders in this period.",
            })}
      </p>
      {page.total === 0 && (
        <p role="status">
          {t("operationalWorkspaces.p1.noPatterns", { defaultValue: "No matches in the available records." })}
        </p>
      )}
      <ul className="divide-y">
        {showDelays
          ? late.pageRows.map((order) => (
              <li key={order.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="wrap-anywhere">{model.names.get(order.partner) ?? `#${order.partner}`}</span>
                {orderLink(order.id, order.due!)}
              </li>
            ))
          : repeats.pageRows.map(({ latest, prior, days }) => (
              <li key={latest.partner} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="wrap-anywhere">
                  {model.names.get(latest.partner) ?? `#${latest.partner}`}
                </span>
                {orderLink(prior.id, prior.at)}
                {orderLink(latest.id, latest.at)}
                <span className="tabular-nums">
                  {t("operationalWorkspaces.p1.interval", { defaultValue: "{{days}} days", days })}
                </span>
              </li>
            ))}
      </ul>
      <TablePager {...page} />
    </section>
  )
}
