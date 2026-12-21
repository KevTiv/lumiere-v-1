import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"
import { ActivityPlanner } from "../../../../web/app/(modules)/calendar/activity-planner"

const mutation = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }))
vi.mock("@lumiere/query-hooks/hooks/calendar", () => ({
  useCreateCalendarEvent: () => ({ mutateAsync: mutation.create }),
  useUpdateCalendarEvent: () => ({ mutateAsync: mutation.update }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: "en" },
  }),
}))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const day = "2099-01-03"
const identity = "ab".repeat(32)
const activity = { id: "72", assignedTo: identity, summary: "Private invoice", isDone: false }
const block = {
  id: "84", description: "lumiere:activity-block:v1:72", userId: identity,
  start: day + "T08:00:00Z", stop: day + "T08:30:00Z",
}
const props = {
  orgId: 7n, identity, timeZone: "UTC", initialDay: day, initialActivity: "72",
  activities: [activity], events: [], close: vi.fn(), canWrite: true,
}
const button = (name: string) => screen.getByRole("button", { name })

it("filters provider busy time and rechecks the chosen slot before saving", async () => {
  const provider = "icloud"
  const status = { connected: true, enabled: true, provider }
  const busy = (end: string) => ({ provider, busy: [{ start: block.start, stop: day + "T" + end + ":00Z" }] })
  const responses = [status, busy("08:30"), status, busy("09:00")]
  const request = vi.fn(async () => Response.json(responses.shift()))
  vi.stubGlobal("fetch", request)
  const refresh = vi.fn().mockResolvedValue(props)
  render(<ActivityPlanner {...props} syncScope={{ actor: identity, organizationId: "7", companyId: "9" }} refresh={refresh} />)
  fireEvent.click(await screen.findByText("08:30"))
  expect(screen.queryByText("08:00")).toBeNull()
  fireEvent.click(button("Reserve time"))
  await screen.findByText(/overlaps a busy event/)
  expect(request).toHaveBeenCalledTimes(4)
  expect(mutation.create).not.toHaveBeenCalled()
})

it("offers local availability only after the user acknowledges an unavailable provider", async () => {
  const request = vi.fn(async () => Response.json({}, { status: 503 }))
  vi.stubGlobal("fetch", request)
  const refresh = vi.fn().mockResolvedValue(props)
  render(<ActivityPlanner {...props} syncScope={{ actor: identity, organizationId: "7", companyId: "9" }} refresh={refresh} />)
  const localOnly = await screen.findByText("Use Lumière availability only")
  expect(screen.queryByText("08:00")).toBeNull()
  fireEvent.click(localOnly)
  fireEvent.click(button("08:00"))
  fireEvent.click(button("Reserve time"))
  await waitFor(() => expect(mutation.create).toHaveBeenCalledOnce())
  expect(request).toHaveBeenCalledOnce()
})

it("creates private busy time without copying the activity title, then returns to the selected date", async () => {
  const refresh = vi.fn().mockResolvedValue(props)
  render(<ActivityPlanner {...props} initialActivity="" refresh={refresh} />)
  chooseSelectValue(screen.getByRole("combobox", { name: "My open activities" }), activity.id)
  fireEvent.click(button("08:00"))
  fireEvent.click(button("Reserve time"))
  await waitFor(() => expect(props.close).toHaveBeenCalledWith(day))
  expect(refresh).toHaveBeenCalledOnce()
  expect(mutation.create).toHaveBeenCalledOnce()
  expect(mutation.create.mock.calls[0]?.[0]).toMatchObject({
    name: "Work review", description: block.description, privacy: "private", showAs: "busy", partnerIds: [],
  })
})

it("a late conflicting reservation prevents a second save and leaves the selection open", async () => {
  const refresh = vi.fn().mockResolvedValue({ ...props, events: [block] })
  render(<ActivityPlanner {...props} refresh={refresh} />)
  fireEvent.click(button("08:00"))
  fireEvent.click(button("Reserve time"))
  await screen.findByText(/overlaps a busy event/)
  expect(mutation.create).not.toHaveBeenCalled()
  expect(props.close).not.toHaveBeenCalled()
})

it("moves just the referenced block when it still belongs to the same activity", async () => {
  const refresh = vi.fn().mockResolvedValue({ ...props, events: [block] })
  render(<ActivityPlanner {...props} events={[block]} initialBlock="84" refresh={refresh} />)
  fireEvent.click(button("08:30"))
  fireEvent.click(button("Move this block"))
  await waitFor(() => expect(props.close).toHaveBeenCalledWith(day))
  expect(mutation.create).not.toHaveBeenCalled()
  expect(mutation.update).toHaveBeenCalledWith({
    eventId: "84",
    params: {
      start: { microsSinceUnixEpoch: BigInt(Date.parse(day + "T08:30:00Z")) * 1000n },
      stop: { microsSinceUnixEpoch: BigInt(Date.parse(day + "T09:00:00Z")) * 1000n },
    },
  })
})

it("a completed or reassigned activity cannot be scheduled after a fresh read", async () => {
  const refresh = vi.fn().mockResolvedValue({ ...props, activities: [{ ...activity, isDone: true }] })
  render(<ActivityPlanner {...props} refresh={refresh} />)
  fireEvent.click(button("08:00"))
  fireEvent.click(button("Reserve time"))
  await screen.findByText(/Could not verify/)
  expect(mutation.create).not.toHaveBeenCalled()
  expect(props.close).not.toHaveBeenCalled()
})
