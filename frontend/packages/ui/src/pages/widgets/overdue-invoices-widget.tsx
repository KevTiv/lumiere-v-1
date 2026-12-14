"use client"

import { useCurrencyFormat } from "../../lib/currency-context"

interface OverdueInvoicesData {
  count: number
  totalAmount: number
  oldestDays: number
}

export function OverdueInvoicesWidget({ data }: { data: OverdueInvoicesData }) {
  const { money } = useCurrencyFormat()
  const status = data.count === 0 ? "green" : data.oldestDays > 60 ? "red" : "amber"
  const colorClass =
    status === "green" ? "text-success" : status === "red" ? "text-destructive" : "text-warning"
  const bgClass =
    status === "green"
      ? "bg-success/10"
      : status === "red"
        ? "bg-destructive/10"
        : "bg-warning/10"

  return (
    <div className={`rounded-lg p-(--panel-padding) ${bgClass}`}>
      <div className="flex flex-wrap items-start justify-between gap-2 tabular-nums [overflow-wrap:anywhere]">
        <div>
          <p className={`text-(length:--metric-size) leading-snug font-semibold ${colorClass}`}>{data.count}</p>
          <p className="text-sm text-muted-foreground mt-1">
            overdue invoice{data.count !== 1 ? "s" : ""}
          </p>
        </div>
        <div className="ml-auto text-right">
          <p className={`text-lg font-semibold ${colorClass}`}>{money(data.totalAmount)}</p>
          <p className="text-xs text-muted-foreground">total outstanding</p>
        </div>
      </div>
      {data.count > 0 && (
        <p className="text-xs text-muted-foreground mt-3">
          Oldest:{" "}
          <span className={`font-medium ${colorClass}`}>{data.oldestDays} days</span> overdue
        </p>
      )}
    </div>
  )
}
