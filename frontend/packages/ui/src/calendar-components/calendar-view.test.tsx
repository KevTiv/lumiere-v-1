import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CalendarView } from "./calendar-view"
import type { CalendarEvent } from "../lib/calendar-types"
import { renderToString } from "react-dom/server"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key, i18n: { language: "en" } }) }))
afterEach(cleanup)
const date = new Date(2026, 9, 28)
const event: CalendarEvent = { id: "7", title: "Supplier review", startTime: new Date(2026, 9, 28, 9), endTime: new Date(2026, 9, 28, 10), type: "meeting", status: "cancelled", allDay: true, attendees: [], createdBy: "", visibility: "private" }
function props() {
  return { events: [event], viewMode: "agenda" as const, currentDate: date, selectedDate: null, searchTerm: "", selectedEventId: null, onViewModeChange: vi.fn(), onPrevMonth: vi.fn(), onNextMonth: vi.fn(), onToday: vi.fn(), onSelectDate: vi.fn(), onSearchChange: vi.fn(), onSelectEvent: vi.fn() }
}

describe("calendar working views", () => {
  it("renders a deterministic server fallback before browser-local dates and timezone", () => {
    const html = renderToString(<CalendarView {...props()} />)
    expect(html).toContain('data-testid="calendar-workspace-loading"')
    expect(html).not.toContain("Supplier review")
    expect(html).not.toContain("Times shown")
  })
  it("shows date-grouped all-day and cancelled events with an explicit selected-item action", () => {
    const input = props()
    render(<CalendarView {...input} />)
    expect(screen.getByText("All day")).toBeTruthy()
    expect(screen.getByText("Cancelled")).toBeTruthy()
    fireEvent.click(screen.getByTestId("calendar-agenda-event-7"))
    expect(input.onSelectEvent).toHaveBeenCalledWith("7")
    expect(screen.queryByRole("button", { name: "calendar.view.newEvent" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^Day$/ }))
    expect(input.onViewModeChange).toHaveBeenCalledWith("day")
  })

  it("shows participants and the source event in the selected event details", () => {
    const input = props()
    render(<CalendarView {...input} events={[{ ...event, attendees: ["Ada Lovelace", "Grace Hopper"] }]} selectedEventId="7" eventHref={() => "/calendar/events/7?returnTo=%2Fcalendar%3Ftab%3Devents"} timeZone="UTC" />)
    const detail = screen.getByRole("dialog")
    expect(detail.textContent).toContain("Ada Lovelace, Grace Hopper")
    expect(screen.getByTestId("calendar-event-open").getAttribute("href")).toBe("/calendar/events/7?returnTo=%2Fcalendar%3Ftab%3Devents")
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(input.onSelectEvent).toHaveBeenCalledWith(null)
  })

  it("opens a generated occurrence through the original record without editing the series implicitly", () => {
    const currentDate = new Date("2026-11-03T00:00:00Z")
    const recurring = {
      ...event,
      allDay: false,
      startTime: new Date("2026-11-02T09:00:00Z"),
      endTime: new Date("2026-11-02T10:00:00Z"),
      isRecurring: true,
      recurrenceRule: "FREQ=DAILY;COUNT=2",
    }
    const input = {
      ...props(),
      currentDate,
      events: [recurring],
      timeZone: "UTC",
      eventHref: (id: string) => `/calendar/events/${id}`,
      onEditEvent: vi.fn(),
      onDeleteEvent: vi.fn(),
    }
    const view = render(<CalendarView {...input} />)
    const occurrenceId = `7@${new Date("2026-11-03T09:00:00Z").getTime()}`
    fireEvent.click(screen.getByTestId(`calendar-agenda-event-${occurrenceId}`))
    expect(input.onSelectEvent).toHaveBeenCalledWith(occurrenceId)
    view.rerender(<CalendarView {...input} selectedEventId={occurrenceId} />)
    expect(screen.getByTestId("calendar-event-open").getAttribute("href")).toBe("/calendar/events/7")
    expect(screen.queryByRole("button", { name: "calendar.view.edit" })).toBeNull()
  })

  it("keeps the selected-day agenda outside the month grid's horizontal scroll region", () => {
    const friday = new Date("2026-10-30T12:00:00Z")
    const input = { ...props(), timeZone: "UTC", viewMode: "month" as const }
    const { rerender } = render(<CalendarView {...input} />)
    const grid = screen.getByTestId("calendar-month-grid-scroll")
    const trailingDay = screen.getByRole("button", { name: "Friday, October 30" })
    expect(grid.contains(trailingDay)).toBe(true)
    fireEvent.click(trailingDay)
    expect(input.onSelectDate).toHaveBeenCalledOnce()
    rerender(<CalendarView {...input} selectedDate={friday} />)
    expect(trailingDay.getAttribute("aria-pressed")).toBe("true")
    expect(grid.contains(screen.getByRole("region", { name: "Friday, October 30" }))).toBe(false)
  })

  it("keeps month date and event controls independent and ignores missing selected rows", () => {
    const input = props()
    const { container } = render(<CalendarView {...input} viewMode="month" selectedEventId="unavailable" />)
    expect(container.querySelector("button button")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Wednesday, October 28" }))
    expect(input.onSelectDate).toHaveBeenCalledTimes(1)
    expect(input.onSelectEvent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Supplier review All day" }))
    expect(input.onSelectEvent).toHaveBeenCalledWith("7")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
