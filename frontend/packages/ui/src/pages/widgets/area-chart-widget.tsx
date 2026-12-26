"use client"

import { useSeriesMarks } from "./use-series-marks"
import { useCurrencyFormat } from "../../lib/currency-context"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "../../components/chart"
import { formatChartTick } from "../../lib/chart-format"
import { categoryClickProps, renderActiveSquareDot, renderSquareDot } from "../../charts/chart-kit"
import type { AreaChartWidget as AreaChartWidgetType } from "../../lib/dashboard-types"

export function AreaChartWidget({ data }: { data: AreaChartWidgetType["data"] }) {
  const { locale } = useCurrencyFormat()
  const { config, marks } = useSeriesMarks(data.series, "line")
  return (
    <ChartContainer config={config} className="aspect-auto h-[300px] w-full">
      <AreaChart {...categoryClickProps(data.onCategoryClick)} data={data.values} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey={data.xAxisKey} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
        <YAxis allowDecimals={data.allowDecimals} tickLine={false} axisLine={false} width={48} tickFormatter={(value: number) => formatChartTick(value, undefined, locale)} />
        <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
        {data.series.length > 1 ? <ChartLegend content={<ChartLegendContent />} /> : null}
        {data.series.map((s, index) => (
          <Area
            key={s.name}
            type="linear"
            dataKey={s.name}
            stroke={s.color}
            strokeWidth={2}
            strokeDasharray={marks[index]!.dash}
            fill={s.color}
            fillOpacity={0.12}
            dot={renderSquareDot(s.color)}
            activeDot={renderActiveSquareDot(s.color)}
          />
        ))}
      </AreaChart>
    </ChartContainer>
  )
}
