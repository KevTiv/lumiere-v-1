"use client"

import type { MetricsWidget as MetricsWidgetType } from "../../lib/dashboard-types"

export function MetricsWidget({ data }: { data: MetricsWidgetType["data"] }) {
  if (data.metrics.length === 0) {
    return (
      <div className="flex min-h-24 items-center justify-center rounded-(--panel-radius) border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
        No metrics to display yet.
      </div>
    )
  }
  return (
    <div className="space-y-(--section-gap)">
      {data.metrics.map((metric, index) => {
        const percentage = Math.round((metric.value / metric.max) * 100)
        return (
          <div key={index} className="space-y-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 text-sm [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">{metric.label}</span>
              <span className="ml-auto text-right font-medium tabular-nums">{metric.value.toLocaleString()} / {metric.max.toLocaleString()}</span>
            </div>
            <div className="h-2 bg-secondary rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{
                  width: `${percentage}%`,
                  backgroundColor: metric.color || "hsl(var(--primary))"
                }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}
