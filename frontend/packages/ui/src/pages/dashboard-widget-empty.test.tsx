import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { DashboardGrid } from "./dashboard-grid"
import { DashboardWidgetRenderer } from "./dashboard-widget-renderer"
import type { BarChartWidget, DashboardSection, DashboardWidget } from "../lib/dashboard-types"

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

test("empty tables, lists, donuts, and metric cards render an empty notice instead of blank cards or header-only tables", () => {
  const table: DashboardWidget = {
    id: "empty-table",
    type: "table",
    title: "Recent orders",
    width: "full",
    data: {
      columns: [{ key: "name", label: "Order" }, { key: "total", label: "Total", align: "right" }],
      rows: [],
    },
  }
  const tableHtml = renderToStaticMarkup(<DashboardWidgetRenderer widget={table} widthClass="" testId="w-table" />)
  expect(tableHtml).toContain("No data to display yet.")
  expect(tableHtml).not.toContain("<table")
  expect(tableHtml).not.toContain("<th")

  const emptyWidgets: DashboardWidget[] = [
    { id: "empty-metrics", type: "metrics", title: "Goals", width: "1/2", data: { metrics: [] } },
    { id: "empty-stats", type: "stat-cards", title: "KPIs", width: "full", data: { stats: [] } },
    { id: "empty-rings", type: "activity-rings", title: "Activity", width: "1/2", data: { rings: [] } },
    { id: "empty-tiles", type: "ios-tiles", title: "Highlights", width: "1/2", data: { tiles: [] } },
    { id: "empty-countdown", type: "countdown", title: "Deadlines", width: "1/2", data: { items: [] } },
  ]
  for (const widget of emptyWidgets) {
    const html = renderToStaticMarkup(<DashboardWidgetRenderer widget={widget} widthClass="" />)
    expect(html).toContain("No data to display yet.")
    expect(html).not.toContain("NaN")
  }

  const emptyDonut: DashboardWidget = {
    id: "empty-donut",
    type: "donut-chart",
    title: "Pipeline mix",
    width: "1/2",
    data: { segments: [], emptyLabel: "No opportunities in pipeline." },
  }
  const donutHtml = renderToStaticMarkup(<DashboardWidgetRenderer widget={emptyDonut} widthClass="" />)
  expect(donutHtml).toContain("No opportunities in pipeline.")
})

test("stat-cards omit string-named icons cleanly for consistent typography", () => {
  const widget: DashboardWidget = {
    id: "stats",
    type: "stat-cards",
    title: "Key figures",
    width: "full",
    data: {
      stats: [
        { label: "Revenue", value: "$12,000", icon: "dollar" },
        { label: "Pending", value: 5, icon: "unknown-icon-name" },
      ],
    },
  }
  const html = renderToStaticMarkup(<DashboardWidgetRenderer widget={widget} widthClass="" />)
  expect(html).toContain("Revenue")
  expect(html).toContain("Pending")
  expect(html).not.toContain("<svg")
})

test("DashboardGrid promotes section headings above widget titles and suppresses duplicate single-widget headings", () => {
  const sections: DashboardSection[] = [
    {
      id: "dup",
      title: "Recent Orders",
      widgets: [
        {
          id: "orders",
          type: "table",
          title: "recent orders",
          width: "full",
          data: { columns: [{ key: "name", label: "Order" }], rows: [{ name: "SO-001" }] },
        },
      ],
    },
    {
      id: "multi",
      title: "Commercial Overview",
      widgets: [
        { id: "a", type: "kpi", title: "Open Quotes", width: "1/2", data: { label: "Open Quotes", value: 12 } },
        { id: "b", type: "kpi", title: "Confirmed", width: "1/2", data: { label: "Confirmed", value: 8 } },
      ],
    },
    {
      id: "empty-actions",
      title: "Shortcuts",
      widgets: [
        { id: "qa", type: "quick-actions", title: "Actions", width: "full", data: { actions: [] } },
      ],
    },
  ]
  const html = renderToStaticMarkup(<DashboardGrid sections={sections} />)
  // Duplicate outer section <h2> is suppressed for single widget with matching title.
  expect(html).not.toContain(">Recent Orders</h2>")
  expect(html).toContain("recent orders")
  // Distinct section heading is styled stronger than widget titles (text-base text-foreground).
  expect(html).toContain('class="text-base font-semibold tracking-tight text-foreground">Commercial Overview</h2>')
  // Section with only empty quick-actions leaves no orphaned heading.
  expect(html).not.toContain("Shortcuts")
})
