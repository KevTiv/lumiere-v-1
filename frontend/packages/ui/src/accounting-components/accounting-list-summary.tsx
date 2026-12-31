import { X } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { useCurrencyFormat } from "../lib/currency-context"
import { listMoney, type AccountingCurrencySummary, type AccountingListDisplayProps } from "./accounting-list-display"

export function AccountingListFilters({ initialFilters = {}, onInitialFilterClear }: Pick<AccountingListDisplayProps, "initialFilters" | "onInitialFilterClear">) {
  return Object.keys(initialFilters).length ? <div className="flex flex-wrap items-center gap-2" aria-label="Linked record filters">
    {Object.entries(initialFilters).map(([key, value]) => <span key={key} className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 text-xs">
      <span className="break-all">{key}: {value}</span>
      {onInitialFilterClear ? <Button variant="ghost" size="icon" className="size-5" aria-label={`Clear ${key} filter`} onClick={() => onInitialFilterClear(key)}><X className="size-3.5" /></Button> : null}
    </span>)}
  </div> : null
}

export function AccountingListSummary({ groups }: { groups: readonly AccountingCurrencySummary[] }) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  if (groups.length < 2) return null
  return <div className="grid gap-2 sm:grid-cols-2" aria-label="Totals by currency">
    {groups.map((group) => <dl key={group.key} className="min-w-0 space-y-2 rounded-(--panel-radius) border bg-muted/20 p-(--panel-padding) text-sm">
      <dt className="font-medium">{group.label}</dt>
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs"><dt className="text-muted-foreground">{t("accounting.invoices.total", { defaultValue: "Total" })}</dt><dd className="break-words tabular-nums">{group.total == null ? "—" : listMoney(group.total, group.currency, locale)}</dd></div>
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs"><dt className="text-muted-foreground">{t("accounting.invoices.balanceDue", { defaultValue: "Balance due" })}</dt><dd className="break-words tabular-nums">{group.residual == null ? "—" : listMoney(group.residual, group.currency, locale)}</dd></div>
    </dl>)}
  </div>
}
