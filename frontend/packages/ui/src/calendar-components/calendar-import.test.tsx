import { webcrypto } from "node:crypto"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CalendarImport } from "../../../../web/app/(modules)/calendar/calendar-import"

const actions = vi.hoisted(() => ({ refetch: vi.fn(), create: vi.fn() }))
vi.mock("@lumiere/query-hooks/hooks/calendar", () => ({
  useCalendarEvents: () => ({ data: [], isSuccess: true, refetch: actions.refetch }),
  useCreateCalendarEvent: () => ({ mutateAsync: actions.create }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: "en" },
  }),
}))

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  actions.refetch.mockResolvedValue({ isSuccess: true, data: [] })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

async function preview() {
  const view = render(<CalendarImport orgId={7n} scopeKey="user-1" timeZone="Africa/Kigali" />)
  fireEvent.click(screen.getByText("Import .ics"))
  const picker = await screen.findByLabelText("iCalendar file (.ics)")
  const file = new File([], "schedule.ics", { type: "text/calendar" })
  const events = ["Morning", "Lunch", "Evening"].map((title, i) => [
    "BEGIN:VEVENT", "UID:7-" + (i + 1) + "@calendar.lumiere", "SUMMARY:" + title,
    "DTSTART:20270501T1" + i + "0000Z", "DTEND:20270501T1" + i + "3000Z",
    "DESCRIPTION:Personal details", "ATTENDEE:mailto:manager@example.test", "END:VEVENT",
  ].join("\r\n"))
  file.text = async () => ["BEGIN:VCALENDAR", ...events, "END:VCALENDAR"].join("\r\n")
  fireEvent.change(picker, { target: { files: [file] } })
  fireEvent.click(await screen.findByRole("checkbox", { name: /Morning/ }))
  fireEvent.click(screen.getByRole("checkbox", { name: /Lunch/ }))
  expect(actions.create).not.toHaveBeenCalled()
  return view
}

it("rechecks duplicates before importing only selected events without notes or invitations", async () => {
  actions.refetch.mockResolvedValueOnce({ isSuccess: true, data: [{ id: "1" }] })
  await preview()
  fireEvent.click(screen.getByRole("button", { name: /Import selected/ }))
  await screen.findByText("Imported")
  expect(actions.refetch).toHaveBeenCalledOnce()
  expect(actions.create).toHaveBeenCalledOnce()
  expect(actions.create.mock.calls[0]![0]).toMatchObject({
    name: "Lunch", privacy: "private", description: undefined, partnerIds: [],
  })
})

it("stops a batch when the user leaves the authorized calendar during the first write", async () => {
  const pending = Promise.withResolvers<void>()
  actions.create.mockReturnValueOnce(pending.promise)
  const view = await preview()
  fireEvent.click(screen.getByRole("button", { name: /Import selected/ }))
  await waitFor(() => expect(actions.create).toHaveBeenCalledOnce())
  view.unmount()
  await act(async () => { pending.resolve() })
  expect(actions.create).toHaveBeenCalledOnce()
})
