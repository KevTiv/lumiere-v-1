import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"

// jsdom has no layout, so ResponsiveContainer would measure 0x0 and render nothing.
// Give it a fixed size so these tests exercise the chart children (axes, series).
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts")
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 600, height: 300 } as object),
  }
})

import { AreaChartWidget } from "./area-chart-widget"
import { BarChartWidget } from "./bar-chart-widget"
import { LineChartWidget } from "./line-chart-widget"

const values = [
  { month: "Jan", revenue: 100 },
  { month: "Feb", revenue: 140 },
]
const series = [{ name: "revenue", color: "hsl(var(--chart-1))" }]

// Regression: recharts@2 with a mismatched react-is drops Fragment-wrapped chart
// children, so axes and series silently disappear.
test("line chart renders axes and series", () => {
  const html = renderToStaticMarkup(
    <LineChartWidget data={{ xAxisKey: "month", series, values }} />,
  )
  expect(html).toContain("recharts-xAxis")
  expect(html).toContain("recharts-yAxis")
  expect(html).toContain("recharts-line")
})

test("area chart renders axes and series", () => {
  const html = renderToStaticMarkup(
    <AreaChartWidget data={{ xAxisKey: "month", series, values }} />,
  )
  expect(html).toContain("recharts-xAxis")
  expect(html).toContain("recharts-area")
})

test("area charts use flat fills without gradients and render square marks including isolated points", () => {
  const data = {
    xAxisKey: "month",
    series: [{ name: "Expected value / Q4 (€)", color: "hsl(var(--chart-1))" }],
    values: [
      { month: "Jan", "Expected value / Q4 (€)": null },
      { month: "Feb", "Expected value / Q4 (€)": 3 },
      { month: "Mar", "Expected value / Q4 (€)": null },
    ],
  }
  const html = renderToStaticMarkup(<AreaChartWidget data={data} />)
  const document = new DOMParser().parseFromString(html, "text/html")
  expect(document.querySelectorAll("linearGradient")).toHaveLength(0)
  const fills = [...document.querySelectorAll(".recharts-area-area")].map((area) => area.getAttribute("fill"))
  expect(fills).toEqual(["hsl(var(--chart-1))"])
  expect(document.querySelectorAll('rect[data-chart-mark="square"]')).toHaveLength(1)
})

test("line charts render square marks for isolated points", () => {
  const isolated = [
    { month: "Jan", revenue: null },
    { month: "Feb", revenue: 140 },
    { month: "Mar", revenue: null },
  ]
  const html = renderToStaticMarkup(
    <LineChartWidget data={{ xAxisKey: "month", series, values: isolated }} />,
  )
  const document = new DOMParser().parseFromString(html, "text/html")
  expect(document.querySelectorAll('rect[data-chart-mark="square"]')).toHaveLength(1)
})

test.each(["horizontal", "vertical"] as const)("count bar chart (%s) has whole-record numeric ticks", (layout) => {
  const html = renderToStaticMarkup(<BarChartWidget data={{ categoryKey: "month", layout, allowDecimals: false, series, values: [{ month: "Jan", revenue: 1 }, { month: "Feb", revenue: 3 }] }} />)
  const document = new DOMParser().parseFromString(html, "text/html")
  const ticks = [...document.querySelectorAll(`.recharts-${layout === "horizontal" ? "xAxis" : "yAxis"} .recharts-cartesian-axis-tick-value tspan`)].map((tick) => Number(tick.textContent))
  expect(ticks.length).toBeGreaterThan(0)
  expect(ticks.every(Number.isInteger)).toBe(true)
})

test.each(["horizontal", "vertical"] as const)("bar chart (%s) renders axes and bars", (layout) => {
  const html = renderToStaticMarkup(
    <BarChartWidget data={{ categoryKey: "month", layout, series, values }} />,
  )
  expect(html).toContain("recharts-xAxis")
  expect(html).toContain("recharts-yAxis")
  expect(html).toContain("recharts-bar")
})
