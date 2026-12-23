import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WarehouseCountReviews } from "@/app/(modules)/inventory/warehouse-count-reviews"

const transport = vi.hoisted(() => ({ reviews: vi.fn(), apply: vi.fn(), fail: vi.fn() }))
vi.mock("@lumiere/query-hooks/hooks/inventory", () => ({ useWarehouseSyncTransport: () => transport }))
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => [key, ...Object.values(values ?? {})].join(" "),
  }),
}))

afterEach(cleanup)

it("shows the captured count and revision, then rechecks the count before approval", async () => {
  const count = {
    cycle_count_id: "61", product_id: "47", location_id: "22", uom_id: "3", lot_id: "9",
    base_cycle_updated_at_micros: "9007199254740993", base_expected_qty: 75.5, qty_counted: 0,
  }
  const assignment = {
    id: "19", organizationId: "7", companyId: "8", warehouseId: "21",
    createUid: "b".repeat(64), status: "awaiting_approval", payload: JSON.stringify(count),
  }
  transport.reviews.mockResolvedValueOnce([assignment]).mockResolvedValueOnce([
    { ...assignment, payload: JSON.stringify({ ...count, qty_counted: 10 }) },
  ])
  render(<WarehouseCountReviews organizationId={7n} companyId={8n} actorIdentity={"a".repeat(64)} />)
  const diff = await screen.findByTestId("history-field-diff")
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain(count.base_cycle_updated_at_micros)
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("75.5")
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toMatch(/counted0$/)
  expect(diff.querySelector("dt")?.textContent).toContain("reviewLot 9")
  fireEvent.click(screen.getByRole("button", { name: /reviewApprove/ }))
  expect(transport.apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: /common.confirm/ }))
  await screen.findByText(/reviewUnknown/)
  expect(transport.apply).not.toHaveBeenCalled()
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
})
