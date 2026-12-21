"use client"

import { useMemo, useState } from "react"
import { Button } from "../components/button"
import { cn } from "../lib/utils"
import type { BankExceptionCategory, BankExceptionQueueItem } from "./reconciliation-workbench-model"

export interface ReconciliationExceptionQueueProps {
  items: readonly BankExceptionQueueItem[]
  focusedLineId?: string | null
  onFocusLine: (lineId: string) => void
}

const CATEGORIES: readonly { readonly id: "all" | BankExceptionCategory; readonly label: string }[] = [
  { id: "all", label: "All exceptions" },
  { id: "short", label: "Short / Partial" },
  { id: "excess", label: "Excess / Overpayment" },
  { id: "unmatched", label: "Unmatched" },
  { id: "conflicting", label: "Conflicting" },
]

function formatQueueAmount(item: BankExceptionQueueItem, value: number): string {
  const formatted = new Intl.NumberFormat(undefined, {
    ...(item.currencyCode ? { style: "currency", currency: item.currencyCode, currencyDisplay: "code" } : {}),
    minimumFractionDigits: item.decimalPlaces,
    maximumFractionDigits: item.decimalPlaces,
  }).format(value)
  return item.currencyCode ? formatted : `${formatted} · Currency #${item.currencyId}`
}

function categoryBadgeClass(category: BankExceptionCategory): string {
  switch (category) {
    case "short":
      return "bg-amber-500/15 text-amber-800 dark:text-amber-200"
    case "excess":
      return "bg-blue-500/15 text-blue-800 dark:text-blue-200"
    case "unmatched":
      return "bg-muted text-muted-foreground"
    case "conflicting":
      return "bg-destructive/15 text-destructive"
  }
}

export function ReconciliationExceptionQueue({
  items,
  focusedLineId,
  onFocusLine,
}: ReconciliationExceptionQueueProps) {
  const [filter, setFilter] = useState<"all" | BankExceptionCategory>("all")

  const counts = useMemo(() => {
    const summary = { all: items.length, short: 0, excess: 0, unmatched: 0, conflicting: 0 }
    for (const item of items) {
      summary[item.category] += 1
    }
    return summary
  }, [items])

  const visible = useMemo(
    () => (filter === "all" ? items : items.filter((item) => item.category === filter)),
    [filter, items],
  )

  if (items.length === 0) return null

  return (
    <section
      aria-label="Bank reconciliation exception queue"
      data-testid="bank-exception-queue"
      className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-semibold">Exception queue ({items.length})</h4>
          <p className="text-xs text-muted-foreground">
            Review short, excess/unapplied, unmatched, and conflicting statement lines.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter exceptions">
          {CATEGORIES.map((cat) => (
            <Button
              key={cat.id}
              type="button"
              size="sm"
              variant={filter === cat.id ? "secondary" : "outline"}
              className="h-8 px-2.5 text-xs"
              onClick={() => setFilter(cat.id)}
            >
              {cat.label} ({counts[cat.id]})
            </Button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="text-xs text-muted-foreground">No statement lines in this exception category.</p>
      ) : (
        <ul className="max-h-56 space-y-2 overflow-y-auto">
          {visible.map((item) => {
            const focused = focusedLineId != null && focusedLineId === item.lineId
            return (
              <li
                key={item.lineId}
                data-testid={`bank-exception-item-${item.lineId}`}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background p-2.5",
                  focused && "border-primary/60 bg-primary/5",
                )}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium capitalize", categoryBadgeClass(item.category))}>
                      {item.category}
                    </span>
                    <span className="font-medium">
                      {item.lineLabel} · Line #{item.lineId}
                    </span>
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {formatQueueAmount(item, item.bankAmount)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">{item.reason}</p>
                  {item.unappliedAmount > 0 ? (
                    <p className="text-xs font-medium tabular-nums">
                      Unapplied residual: {formatQueueAmount(item, item.unappliedAmount)}
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={focused ? "secondary" : "outline"}
                  className="h-8 px-2.5 text-xs"
                  onClick={() => onFocusLine(item.lineId)}
                >
                  {focused ? "Focused" : "Review line"}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
