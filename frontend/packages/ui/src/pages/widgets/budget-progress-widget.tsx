"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import { useCurrencyFormat } from "../../lib/currency-context"

interface BudgetEntry {
  name: string
  planned: number
  actual: number
  variance: number
}

interface BudgetProgressData {
  budgets: BudgetEntry[]
}

export function BudgetProgressWidget({ data }: { data: BudgetProgressData }) {
  useTranslation()
  const { money } = useCurrencyFormat()
  const fmt = { format: (value: number) => money(value, undefined, { compact: true }) }

  if (data.budgets.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-4">{i18n.t("ui.pages.budgetProgressWidget.noBudgetData")}</p>
    )
  }

  return (
    <div className="space-y-3">
      {data.budgets.map((b, i) => {
        const pct = b.planned > 0 ? Math.min((b.actual / b.planned) * 100, 150) : 0
        const barColor = pct <= 90 ? "bg-success" : pct <= 100 ? "bg-warning" : "bg-destructive"
        const textColor =
          pct <= 90 ? "text-success" : pct <= 100 ? "text-warning" : "text-destructive"
        return (
          <div key={i} className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium truncate">{b.name}</span>
              <span className={`font-semibold ${textColor}`}>{b.variance.toFixed(1)}%</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full ${barColor} transition-[width] duration-300`}
                style={{ width: `${Math.min(pct, 100)}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{fmt.format(b.actual)}</span>
              <span>{i18n.t("ui.pages.budgetProgressWidget.of")}{" "}{fmt.format(b.planned)}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
