"use client"

import { cn } from "@/lib/utils"
import {
  widgetAccentTileClass,
  widgetRingGlowFilter,
  type WidgetAccentKey,
} from "@/lib/theme-colors"

export interface ActivityRingData {
  rings: ActivityRing[]
  showLegend?: boolean
  size?: "sm" | "md" | "lg"
}

export interface ActivityRing {
  id: string
  label: string
  value: number
  max: number
  color: WidgetAccentKey
  unit?: string
}

export function ActivityRingWidget({ data }: { data: ActivityRingData }) {
  if (data.rings.length === 0) {
    return (
      <div className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
        No activity data yet.
      </div>
    )
  }
  const size = data.size || "md"
  const baseSize = size === "sm" ? 150 : size === "md" ? 180 : 220
  const strokeWidth = size === "sm" ? 10 : size === "md" ? 12 : 14
  const gap = 6

  return (
    <div className="flex flex-col lg:flex-row items-center gap-(--group-gap)">
      {/* Rings visualization */}
      <div className="relative" style={{ width: baseSize, height: baseSize }}>
        <svg width={baseSize} height={baseSize} className="transform -rotate-90">
          {data.rings.map((ring, index) => {
            const radius = (baseSize / 2) - (strokeWidth / 2) - (index * (strokeWidth + gap))
            const circumference = 2 * Math.PI * radius
            const progress = Math.min(ring.value / ring.max, 1)
            const offset = circumference - progress * circumference

            return (
              <g key={ring.id}>
                {/* Background track */}
                <circle
                  cx={baseSize / 2}
                  cy={baseSize / 2}
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={strokeWidth}
                  className="text-muted/20"
                />
                {/* Progress arc */}
                <circle
                  cx={baseSize / 2}
                  cy={baseSize / 2}
                  r={radius}
                  fill="none"
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={offset}
                  className={cn(
                    "transition-[stroke-dashoffset,width] duration-700 ease-out",
                    widgetAccentTileClass[ring.color].stroke
                  )}
                  style={{
                    filter: widgetRingGlowFilter[ring.color],
                  }}
                />
              </g>
            )
          })}
        </svg>

        {/* Center content */}
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={cn("font-bold", size === "sm" ? "text-xl" : "text-(length:--metric-size)")}>
            {Math.round((data.rings.reduce((acc, r) => acc + r.value, 0) / data.rings.reduce((acc, r) => acc + r.max, 0)) * 100)}%
          </span>
          <span className="text-xs text-muted-foreground">Complete</span>
        </div>
      </div>

      {/* Legend */}
      {data.showLegend !== false && (
        <div className="flex flex-col gap-3 flex-1">
          {data.rings.map((ring) => {
            const percentage = Math.round((ring.value / ring.max) * 100)
            return (
              <div key={ring.id} className="flex items-center gap-3">
                <div className={cn("w-3 h-3 rounded-full", widgetAccentTileClass[ring.color].bar)} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium truncate">{ring.label}</span>
                    <span className={cn("text-sm font-semibold", widgetAccentTileClass[ring.color].ringText)}>
                      {ring.value}{ring.unit || ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <div className="flex-1 h-1.5 rounded-full bg-muted/30 overflow-hidden">
                      <div
                        className={cn(
                          "h-full rounded-full transition-[stroke-dashoffset,width] duration-500",
                          widgetAccentTileClass[ring.color].bar
                        )}
                        style={{ width: `${percentage}%` }}
                      />
                    </div>
                    <span className="text-xs text-muted-foreground w-12 text-right">
                      / {ring.max}{ring.unit || ''}
                    </span>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
