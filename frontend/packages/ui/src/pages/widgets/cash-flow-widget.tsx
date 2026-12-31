"use client"

import { useCurrencyFormat } from "../../lib/currency-context"

interface CashFlowData {
  arTotal: number
  apTotal: number
  netPosition: number
}

export function CashFlowWidget({ data }: { data: CashFlowData }) {
  const { money } = useCurrencyFormat()
  const fmt = { format: (value: number) => money(value, undefined, { compact: true }) }
  const total = data.arTotal + data.apTotal
  const arPct = total > 0 ? (data.arTotal / total) * 100 : 50
  const isPositive = data.netPosition >= 0

  return (
    <div className="space-y-(--section-gap) tabular-nums [overflow-wrap:anywhere]">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-3">
        <div className="rounded-(--panel-radius) bg-success/10 p-(--panel-padding) text-center">
          <p className="text-xs text-muted-foreground">Receivable (AR)</p>
          <p className="text-xl font-bold text-success">{fmt.format(data.arTotal)}</p>
        </div>
        <div className="rounded-(--panel-radius) bg-destructive/10 p-(--panel-padding) text-center">
          <p className="text-xs text-muted-foreground">Payable (AP)</p>
          <p className="text-xl font-bold text-destructive">{fmt.format(data.apTotal)}</p>
        </div>
      </div>
      <div className="h-2 w-full rounded-full bg-destructive/20 dark:bg-destructive/35 overflow-hidden">
        <div
          className="h-full rounded-full bg-success"
          style={{ width: `${arPct}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm">
        <span className="text-muted-foreground">Net position</span>
        <span className={`font-semibold ${isPositive ? "text-success" : "text-destructive"}`}>
          {isPositive ? "+" : ""}
          {fmt.format(data.netPosition)}
        </span>
      </div>
    </div>
  )
}
