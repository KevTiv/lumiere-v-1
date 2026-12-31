"use client"

import { useTranslation } from "@lumiere/i18n"
import { cn } from "../lib/utils"
import type { ReconciliationAllocationItem } from "./reconciliation-workbench-model"

interface ReconciliationAllocationBreakdownProps {
  kind: "preview" | "booked"
  items: readonly ReconciliationAllocationItem[]
  bankAmount: number
  difference: number
  formatAmount: (amount: number) => string
}

export function ReconciliationAllocationBreakdown({
  kind,
  items,
  bankAmount,
  difference,
  formatAmount,
}: ReconciliationAllocationBreakdownProps) {
  const { t } = useTranslation()
  const booked = kind === "booked"
  const title = booked
    ? t("accounting.bankAllocationBreakdown.booked", {
        defaultValue: "Booked allocation",
      })
    : t("accounting.bankAllocationBreakdown.preview", {
        defaultValue: "Allocation preview",
      })
  // Compare magnitudes for outbound as well as inbound bank lines.
  const remaining = difference * Math.sign(bankAmount)
  const residualLabel =
    remaining < 0
      ? t("accounting.bankAllocationBreakdown.excess", {
          defaultValue: "Selection above bank amount",
        })
      : t("accounting.bankAllocationBreakdown.unmatched", {
          defaultValue: "Bank amount remaining",
        })

  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm"
    >
      <h5 className="font-semibold">{title}</h5>
      <div
        aria-hidden="true"
        className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted"
      >
        {items.map((item) => (
          <span
            key={item.id}
            className={cn("basis-0", booked ? "bg-success" : "bg-primary")}
            style={{ flexGrow: Math.abs(item.amount) }}
          />
        ))}
        {remaining > 0 && (
          <span
            className="basis-0 bg-muted-foreground/30"
            style={{ flexGrow: remaining }}
          />
        )}
      </div>
      <ul className="space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex min-w-0 flex-wrap justify-between gap-2"
          >
            <span>
              {item.documentLabel} ·{" "}
              {t("accounting.bankAllocationBreakdown.item", {
                defaultValue: "Item #{{id}}",
                id: item.id,
              })}
            </span>
            <span className="tabular-nums">{formatAmount(item.amount)}</span>
          </li>
        ))}
      </ul>
      <dl className="flex min-w-0 flex-wrap justify-between gap-2 border-t pt-2">
        <dt>{residualLabel}</dt>
        <dd className="font-medium tabular-nums">
          {formatAmount(Math.abs(remaining))}
        </dd>
      </dl>
    </section>
  )
}
