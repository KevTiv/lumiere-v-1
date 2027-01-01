import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { I18nProvider } from "@lumiere/i18n"
import type { AuditWireRow } from "../lib/audit-log-model"

const actor = "ab".repeat(32)
let rows: AuditWireRow[] = []
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ organizationId: 7 }) }))
vi.mock("@/lib/rbac-context", () => ({ useRBAC: () => ({ checkPermission: () => ({ allowed: false }) }) }))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({ useCompanies: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/auth", () => ({
  useAuditLog: () => ({ data: rows, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useLogAuditEvent: () => ({ isPending: false }),
  useCreateUserSession: () => ({ isPending: false }),
}))
vi.mock("../hooks/use-identity-label-map", () => ({ useIdentityLabelMap: () => new Map([[actor, "Amina Uwase"]]) }))
vi.mock("../forms/form-modal", () => ({ FormModal: () => null }))
import { AuditLog } from "./audit-log"

const at = (daysAgo: number, hour = 9) => {
  const date = new Date()
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo, hour).toISOString()
}
const row = (id: number, action: string, tableName: string, daysAgo: number, extra: AuditWireRow = {}): AuditWireRow =>
  ({ id, action, tableName, recordId: id * 10, userIdentity: `0x${actor}`, timestamp: at(daysAgo), ...extra })
const show = () => render(<I18nProvider language="en"><AuditLog /></I18nProvider>)
const listed = () => screen.queryAllByTestId(/^audit-log-entry-/).map((node) => node.dataset.testid)

beforeEach(() => {
  rows = [
    row(3, "UPDATE", "sale_order", 1, { oldValues: '{"state":"Draft"}', newValues: '{"state":"Sale"}', changedFields: ["state"] }),
    row(2, "DELETE", "product", 2),
    row(1, "CREATE", "role", 2, { userIdentity: undefined }),
  ]
})
afterEach(cleanup)

describe("AuditLog", () => {
  it("names the person behind each event instead of calling everyone System", () => {
    show()
    expect(within(screen.getByTestId("audit-log-entry-3")).getByText("Amina Uwase")).toBeTruthy()
    expect(within(screen.getByTestId("audit-log-entry-1")).getByText("User not recorded")).toBeTruthy()
    expect(screen.queryByText("System")).toBeNull()
  })

  it("filters by tile and by heatmap day, then clears both", () => {
    show()
    fireEvent.click(screen.getByRole("button", { name: /Access changes/ }))
    expect(listed()).toEqual(["audit-log-entry-1"])
    fireEvent.click(screen.getByRole("button", { name: /All events/ }))
    fireEvent.click(screen.getByTestId("activity-heatmap").querySelector('button[data-level="4"]')!)
    expect(listed()).toEqual(["audit-log-entry-2", "audit-log-entry-1"])
    expect(screen.getByTestId("event-histogram")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }))
    expect(listed()).toHaveLength(3)
  })

  it("opens the captured before and after values", () => {
    show()
    fireEvent.click(screen.getByRole("button", { name: /View details: UPDATE/ }))
    const detail = screen.getByTestId("audit-log-detail")
    expect(within(detail).getByText("Draft")).toBeTruthy()
    expect(within(detail).getByText("Sale")).toBeTruthy()
    expect(within(detail).getByText(actor)).toBeTruthy()
  })

  it("marks days before the row limit as not loaded, never as zero", () => {
    rows = Array.from({ length: 500 }, (_, index) => row(500 - index, "UPDATE", "product", 3))
    show()
    const days = [...screen.getByTestId("activity-heatmap").querySelectorAll<HTMLElement>("[data-day]")]
    expect(days.at(-5)?.dataset.level).toBe("not-loaded")
    expect(days.at(-4)?.getAttribute("aria-label")).toContain("at least 500")
    expect(days.at(-3)?.dataset.level).toBe("0")
    expect(screen.getByTestId("audit-log-coverage")).toBeTruthy()
  })
})
