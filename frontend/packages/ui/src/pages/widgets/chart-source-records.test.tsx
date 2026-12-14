import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { installSelectDomShims } from "../../components/select-test-utils"
import { DashboardWidgetRenderer } from "../dashboard-widget-renderer"
import type { BarChartWidget } from "../../lib/dashboard-types"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("./bar-chart-widget", () => ({
  BarChartWidget: ({ data }: { data: BarChartWidget["data"] }) => (
    <button type="button" onClick={() => data.onCategoryClick?.("Sale")}>
      Sale bar
    </button>
  ),
}))

beforeAll(installSelectDomShims)
afterEach(cleanup)

const rows = Array.from({ length: 26 }, (_, index) => ({
  id: String(index + 1),
  label: "SO-" + (index + 1),
  href: "/sales/orders/" + (index + 1),
}))
const widget: BarChartWidget = {
  id: "1",
  type: "bar-chart",
  title: "Orders",
  width: "full",
  sourceRecords: {
    scopeKey: "company-1",
    byCategory: new Map([
      ["Sale", rows],
      ["Draft", [{ id: "28", label: "SO-28", href: "/sales/orders/28" }]],
    ]),
  },
  data: {
    categoryKey: "state",
    series: [{ name: "Total", color: "red" }],
    values: [
      { state: "Sale", Total: 26 },
      { state: "Draft", Total: 1 },
    ],
  },
}

it("keeps keyboard selection focused, paginates exact links and clears them after a scope change", async () => {
  const { rerender } = render(<DashboardWidgetRenderer widget={widget} widthClass="" />)
  const select = screen.getByRole("combobox", { name: "reports.chartRecords.title" })
  expect(screen.queryByRole("link")).toBeNull()
  const choose = (name: string) => {
    fireEvent.keyDown(select, { key: "Enter" })
    fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" })
  }
  choose("Sale")
  await waitFor(() => expect(document.activeElement).toBe(select))
  expect(screen.getAllByRole("link")).toHaveLength(25)
  fireEvent.click(screen.getByRole("button", { name: "common.next" }))
  expect(screen.getByRole("link").getAttribute("href")).toBe("/sales/orders/26")
  choose("Draft")
  expect(screen.getByRole("link").getAttribute("href")).toBe("/sales/orders/28")
  fireEvent.click(screen.getByRole("button", { name: "Sale bar" }))
  expect(screen.getAllByRole("link")[0]?.getAttribute("href")).toBe("/sales/orders/1")
  rerender(
    <DashboardWidgetRenderer
      widget={{
        ...widget,
        sourceRecords: {
          scopeKey: "company-2",
          byCategory: new Map([["Sale", rows]]),
        },
      }}
      widthClass=""
    />,
  )
  expect(screen.queryByRole("link")).toBeNull()
  rerender(
    <DashboardWidgetRenderer widget={{ ...widget, sourceRecords: undefined }} widthClass="" />,
  )
  expect(screen.queryByRole("combobox")).toBeNull()
})
