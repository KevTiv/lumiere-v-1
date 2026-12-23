import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { FleetDriverPreview } from "../../../../web/app/(modules)/fleet/fleet-driver-preview"

const access = vi.hoisted(() => ({ allowed: true, request: vi.fn() }))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ identity: "operator", organizationId: 7 }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, checkPermission: () => ({ allowed: access.allowed }) }),
}))
vi.mock("@/lib/api-fetch", () => ({ apiFetch: access.request }))

afterEach(() => {
  cleanup()
  access.allowed = true
  access.request.mockReset()
})

const vehicle = { id: "41", organizationId: 7, companyId: 8, name: "Van 11", licensePlate: "AA-041", driver_name: "Old text" }
const workspace = {
  orgId: 7n, company: 8n, assignmentReady: true, vehicles: [vehicle],
  employeeChoices: [{ id: "9007199254740993", name: "Sam" }, { id: "53", name: "Sam" }],
}
const values = { vehicle_id: "41", driver_id: "53" }

it("reads the exact vehicle assignment, disambiguates employees, and drops cached names if access changes", async () => {
  access.request.mockResolvedValueOnce(Response.json({ data: { ...vehicle, driverId: "9007199254740993" } }))
  const client = new QueryClient()
  const view = (input = values) => (
    <QueryClientProvider client={client}>
      <FleetDriverPreview workspace={workspace} values={input} />
    </QueryClientProvider>
  )
  const { rerender } = render(view())
  const diff = await screen.findByTestId("history-field-diff")
  expect(access.request.mock.calls[0]?.[0]).toBe("/api/authoritative/fleet-vehicles/41?companyId=8")
  expect(diff.textContent).toContain("Van 11 · AA-041")
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("#9007199254740993 · Sam")
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain("#53 · Sam")
  expect(diff.textContent).not.toContain("Old text")
  rerender(view({ ...values, driver_id: "unassigned" }))
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain("None")
  access.allowed = false
  rerender(view())
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText(/Sam/)).toBeNull()
})

it.each([
  { ...vehicle, companyId: 9, driverId: null },
  { ...vehicle, organizationId: 9, driverId: null },
  { ...vehicle, id: "42", driverId: null },
  { ...vehicle, driverId: "99" },
  vehicle,
])("withholds unverified assignments including missing driver_id", async data => {
  access.request.mockResolvedValueOnce(Response.json({ data }))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FleetDriverPreview workspace={workspace} values={values} />
    </QueryClientProvider>,
  )
  expect(await screen.findByText(/current driver assignment could not be verified/)).toBeTruthy()
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
})

it("distinguishes an explicitly empty assignment from an unreadable one", async () => {
  access.request.mockResolvedValueOnce(Response.json({ data: { ...vehicle, driver_id: null } }))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FleetDriverPreview workspace={workspace} values={values} />
    </QueryClientProvider>,
  )
  expect((await screen.findByTestId("history-field-diff")).textContent).toContain("None")
})
