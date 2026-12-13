import * as React from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { i18n } from "@lumiere/i18n"
import { buildModuleTabHref } from "../../lib/dashboard-drill-down"
import type { TFunction } from "i18next"
import { afterEach, expect, test, vi } from "vitest"
import { saleOrderStateChart } from "@/app/(modules)/sales/sale-order-state-chart"
import { DonutChartWidget } from "./donut-chart-widget"

vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts")
  return {
    ...actual,
    // jsdom has no layout. Give the real pie chart a size so we can click its sectors.
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 600, height: 300 } as object),
  }
})

afterEach(cleanup)

test("identical translated labels still drill down by ID from the chart and legend", async () => {
  const navigate = vi.fn()
  const t = (() => "Same") as unknown as TFunction
  const data = saleOrderStateChart(
    [{ state: "Cancel" }, { state: { tag: "Cancelled" } }, { state: { sale: [] } }, { state: "Future" }],
    t,
    navigate,
  )
  expect(data.segments.map(({ id, value }) => [id, value])).toEqual([
    ["Cancelled", 2],
    ["Sale", 1],
    [undefined, 1],
  ])
  const { container } = render(<DonutChartWidget data={data} />)
  const buttons = screen.getAllByRole("button")
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0]!)
  fireEvent.click(buttons[1]!)

  const sectors = () => container.querySelectorAll(".recharts-pie-sector")
  await waitFor(() => expect(sectors()).toHaveLength(3))
  sectors().forEach((sector) => fireEvent.click(sector))
  expect(navigate.mock.calls).toEqual([["Cancelled"], ["Sale"], ["Cancelled"], ["Sale"]])
})

test("switching languages changes the legend but keeps the same canonical route", () => {
  const routes: string[] = []
  const chart = (locale: string) => {
    const t = i18n.getFixedT(locale)
    const data = saleOrderStateChart([{ state: { tag: "Sale" } }], t, (state) => {
      routes.push(buildModuleTabHref("sales", "orders", { state }))
    })
    return <DonutChartWidget data={data} />
  }

  const { rerender } = render(chart("fr"))
  const french = screen.getByRole("button")
  expect(french.textContent).toContain(i18n.getFixedT("fr")("sales.salesOrders.states.Sale"))
  fireEvent.click(french)
  rerender(chart("en"))
  const english = screen.getByRole("button")
  expect(english.textContent).toContain(i18n.getFixedT("en")("sales.salesOrders.states.Sale"))
  fireEvent.click(english)
  expect(routes).toEqual(["/sales?tab=orders&filter=state%3ASale", "/sales?tab=orders&filter=state%3ASale"])
})

test("charts without IDs retain the label callback", () => {
  const onSegmentClick = vi.fn()
  render(<DonutChartWidget data={{ segments: [{ name: "Other", value: 1 }], onSegmentClick }} />)
  fireEvent.click(screen.getByRole("button"))
  expect(onSegmentClick).toHaveBeenCalledWith("Other")
})
