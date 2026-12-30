"use client"

import { useId } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ChartContainer } from "@lumiere/ui/components/chart"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { CartesianGrid, Scatter, ScatterChart, XAxis, YAxis } from "recharts"
import { eventSummary, farmDateLabel, farmEventLabels, type FarmEvent } from "./farm-batch-model"
import {
  businessDayMs,
  farmPerformanceKinds,
  farmPerformanceSeries,
  type FarmPerformancePoint,
} from "./farm-performance"

type PlotCoordinate = { cx?: number; cy?: number; payload?: FarmPerformancePoint }

export function FarmPerformanceCharts({
  events,
  asOf,
  locale,
  onOpenEvent,
}: {
  events: readonly FarmEvent[]
  asOf: string
  locale: string
  onOpenEvent: (id: string) => void
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const series = farmPerformanceSeries(events, asOf)
  const days = [...new Set(Object.values(series).flatMap((points) => points.map(({ day }) => day)))].sort(
    (left, right) => left - right,
  )
  if (!days.length) return null

  const firstDay = days[0]!
  const lastDay = days[days.length - 1]!
  const domain: [number, number] = [firstDay - 1, lastDay + 1]
  const tickCount = Math.min(days.length, 4)
  const ticks = Array.from({ length: tickCount }, (_, index) =>
    days[Math.round((index * (days.length - 1)) / Math.max(tickCount - 1, 1))]!,
  )
  const dateFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" })
  const quantity = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const labels = {
    weighIn: t("farmBatches.meanWeightChart", { defaultValue: "Mean sampled weight (kg per animal)" }),
    mortality: t("farmBatches.recordedDeaths"),
    feedUsage: t("farmBatches.feedConsumedKg"),
    processing: t("farmBatches.processingObservation"),
  }

  return (
    <section className="@container space-y-2" aria-labelledby={headingId}>
      <h2 id={headingId} className={workspaceStyles.sectionTitle}>
        {t("farmBatches.recordedMeasurements", { defaultValue: "Recorded measurements" })}
      </h2>
      <div className="grid gap-3 @2xl:grid-cols-2">
        {farmPerformanceKinds.map((kind) => (
          <div className={`${workspaceStyles.surface} min-w-0 space-y-2 p-(--panel-padding)`} key={kind}>
            <h3 className="text-sm font-semibold">{labels[kind]}</h3>
            {series[kind].length ? (
              <ChartContainer
                className="h-36 w-full"
                config={{ value: { label: labels[kind], color: "var(--chart-1)" } }}
              >
                <ScatterChart margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    type="number"
                    dataKey="day"
                    domain={domain}
                    ticks={ticks}
                    tickFormatter={(day: number) => dateFormat.format(day * businessDayMs)}
                    tickLine={false}
                    axisLine={false}
                    allowDataOverflow
                  />
                  <YAxis
                    type="number"
                    dataKey="value"
                    domain={[0, "auto"]}
                    allowDecimals={kind === "weighIn" || kind === "feedUsage"}
                    tickFormatter={(value: number) => quantity.format(value)}
                    tickLine={false}
                    axisLine={false}
                    width={48}
                  />
                  <Scatter
                    data={series[kind]}
                    fill="var(--color-value)"
                    isAnimationActive={false}
                    shape={({ cx, cy, payload }: PlotCoordinate) => {
                      if (cx == null || cy == null || !payload) return <g />
                      const { event } = payload
                      const label = `${t(farmEventLabels[event.kind])} · ${farmDateLabel(event.businessDate, locale)} · ${eventSummary(event, locale, t)}`
                      return (
                        <circle
                          cx={cx}
                          cy={cy}
                          r={5}
                          className="cursor-pointer stroke-card stroke-2 focus-visible:stroke-ring"
                          fill="var(--color-value)"
                          aria-label={label}
                          role="button"
                          tabIndex={0}
                          onClick={() => onOpenEvent(event.id)}
                          onKeyDown={(keyboardEvent) => {
                            if (keyboardEvent.key !== "Enter" && keyboardEvent.key !== " ") return
                            keyboardEvent.preventDefault()
                            onOpenEvent(event.id)
                          }}
                        >
                          <title>{label}</title>
                        </circle>
                      )
                    }}
                  />
                </ScatterChart>
              </ChartContainer>
            ) : (
              <p className="text-sm text-muted-foreground">{t("farmBatches.unavailable")}</p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
