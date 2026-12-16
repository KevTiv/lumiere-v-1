"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import { useCurrencyFormat } from "../../lib/currency-context"

interface CashFlowData {
  arTotal: number
  apTotal: number
  netPosition: number
}

export function CashFlowWidget({ data }: { data: CashFlowData }) {
  useTranslation()
  const { money } = useCurrencyFormat()
  const fmt = { format: (value: number) => money(value, undefined, { compact: true }) }
  const total = data.arTotal + data.apTotal
  const arPct = total > 0 ? (data.arTotal / total) * 100 : 50
  const isPositive = data.netPosition >= 0

  return (
    <div className="space-y-(--section-gap) tabular-nums [overflow-wrap:anywhere]">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-3">
        <div className="rounded-lg bg-success/10 p-3 text-center">
          <p className="text-xs text-muted-foreground">{i18n.t("ui.pages.cashFlowWidget.receivableAR")}</p>
          <p className="text-lg font-bold text-success">{fmt.format(data.arTotal)}</p>
        </div>
        <div className="rounded-lg bg-destructive/10 p-3 text-center">
          <p className="text-xs text-muted-foreground">{i18n.t("ui.pages.cashFlowWidget.payableAP")}</p>
          <p className="text-lg font-bold text-destructive">{fmt.format(data.apTotal)}</p>
        </div>
      </div>
      <div className="h-2 w-full rounded-full bg-destructive/20 dark:bg-destructive/35 overflow-hidden">
        <div
          className="h-full rounded-full bg-success"
          style={{ width: `${arPct}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm">
        <span className="text-muted-foreground">{i18n.t("ui.pages.cashFlowWidget.netPosition")}</span>
        <span className={`font-semibold ${isPositive ? "text-success" : "text-destructive"}`}>
          {isPositive ? "+" : ""}
          {fmt.format(data.netPosition)}
        </span>
      </div>
    </div>
  )
}
