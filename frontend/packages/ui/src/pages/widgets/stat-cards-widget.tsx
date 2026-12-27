"use client"

import type { StatCardsWidget as StatCardsWidgetType } from "../../lib/dashboard-types"
import { StatCard, StatCardGrid } from "../../components/stat-card"

export function StatCardsWidget({ data }: { data: StatCardsWidgetType["data"] }) {
  if (data.stats.length === 0) {
    return (
      <div className="flex min-h-24 items-center justify-center rounded-(--panel-radius) border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
        No metrics to display yet.
      </div>
    )
  }

  return (
    <StatCardGrid>
      {data.stats.map((stat, index) => (
        <StatCard
          key={index}
          testId={stat.testId ?? `stat-${index}`}
          label={stat.label}
          value={stat.value}
          onClick={stat.onClick}
          change={stat.change ?? undefined}
          changeLabel={stat.changeLabel}
          invertChange={stat.invertChange}
        />
      ))}
    </StatCardGrid>
  )
}
