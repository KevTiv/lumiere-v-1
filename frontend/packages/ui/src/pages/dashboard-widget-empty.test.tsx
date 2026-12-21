import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { DashboardWidgetRenderer } from "./dashboard-widget-renderer"
import type { BarChartWidget, DashboardWidget } from "../lib/dashboard-types"

const zero: BarChartWidget = { id: "zero", type: "bar-chart", title: "Known zero balances", width: "full", data: { categoryKey: "bucket", series: [{ name: "Invoices", color: "hsl(var(--chart-1))" }], values: [{ bucket: "Current", Invoices: 0 }] } }
test("zero-valued financial series can state their domain meaning without changing the shared default", () => {
  const customized = renderToStaticMarkup(<DashboardWidgetRenderer widget={zero} widthClass="" emptyMessage="All plotted amounts are zero for this view." />)
  expect(customized).toContain("All plotted amounts are zero for this view.")
  expect(customized).not.toContain("No data for this period yet.")
  const original = renderToStaticMarkup(<DashboardWidgetRenderer widget={zero} widthClass="" />)
  expect(original).toContain("No data for this period yet.")
})

test("metrics and shortcuts show one title and respect explicit card framing", () => {
  const widgets: DashboardWidget[] = [
    { id: "stats", type: "stat-cards", title: "Metrics", width: "full", data: { stats: [{ label: "Orders", value: 4 }] } },
    { id: "actions", type: "quick-actions", title: "Actions", width: "full", data: { actions: [{ id: "new", label: "Create order", icon: "plus" }] } },
  ]
  for (const widget of widgets) {
    const unframed = renderToStaticMarkup(<DashboardWidgetRenderer widget={widget} widthClass="" />)
    expect(unframed).not.toContain('data-slot="card"')
    expect(unframed.split(widget.title)).toHaveLength(2)
    const framed = renderToStaticMarkup(<DashboardWidgetRenderer widget={{ ...widget, useCard: true }} widthClass="" />)
    expect(framed).toContain('data-slot="card"')
    expect(framed.split(widget.title)).toHaveLength(2)
  }
})

test("empty shortcuts leave no heading, frame or grid cell", () => {
  const widget: DashboardWidget = { id: "actions", type: "quick-actions", title: "Actions", width: "full", data: { actions: [] } }
  for (const useCard of [false, true]) {
    expect(renderToStaticMarkup(<DashboardWidgetRenderer widget={{ ...widget, useCard }} widthClass="" />)).toBe("")
  }
})

test("untitled widgets omit the empty header, but retain chart export controls", () => {
  const kpi: DashboardWidget = { id: "bills", type: "kpi", title: "", width: "1/4", data: { label: "Bills", value: 2 } }
  const stat = renderToStaticMarkup(<DashboardWidgetRenderer widget={kpi} widthClass="" />)
  expect(stat).not.toContain('data-slot="card-header"')
  expect(stat).toContain("Bills")
  const chart = renderToStaticMarkup(<DashboardWidgetRenderer widget={{ ...zero, title: "" }} widthClass="" />)
  expect(chart).toContain('data-slot="card-header"')
  expect(chart).toContain("as CSV")
})
