"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Skeleton } from "../components/skeleton"
import { ChevronLeft, ChevronRight, Plus, Calendar as CalendarIcon, MapPin } from "lucide-react"
import { cn } from "@/lib/utils"
import type { CalendarEvent, ViewMode } from "../lib/calendar-types"
import { calendarDayKey, calendarEventsForDay, calendarPeriodDays, shiftCalendarDate } from "../lib/calendar-dates"
import { zonedCalendarParts, resolveCalendarTimezone } from "@lumiere/erp-shared/calendar-timezone"
import { visibleCalendarOccurrences } from "../lib/calendar-recurrence"
import { EventDetailPanel } from "./event-detail-panel"

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const

interface CalendarViewProps {
  events: CalendarEvent[]
  viewMode: ViewMode
  currentDate: Date
  selectedDate: Date | null
  searchTerm: string
  selectedEventId: string | null
  className?: string
  timeZone?: string
  timezoneSource?: "account" | "browser" | "utc"
  timezoneNotice?: string
  timezoneReady?: boolean
  onViewModeChange: (mode: ViewMode) => void
  onPrevMonth: () => void
  onNextMonth: () => void
  onToday: () => void
  onSelectDate: (date: Date) => void
  onSearchChange: (term: string) => void
  onSelectEvent: (id: string | null) => void
  onCreateEvent?: () => void
  onEditEvent?: (eventId: string) => void
  onDeleteEvent?: (eventId: string) => void
  eventHref?: (eventId: string) => string | undefined
}

export function CalendarView({
  events, viewMode, currentDate, selectedDate, searchTerm, selectedEventId, className, timeZone, timezoneSource, timezoneNotice, timezoneReady = true,
  onViewModeChange, onPrevMonth, onNextMonth, onToday, onSelectDate, onSearchChange,
  onSelectEvent, onCreateEvent, onEditEvent, onDeleteEvent, eventHref,
}: CalendarViewProps) {
  const { t, i18n } = useTranslation()
  const [browserReady, setBrowserReady] = useState(false)
  useEffect(() => { setBrowserReady(true) }, [])
  const locale = i18n.language
  const fallback = resolveCalendarTimezone(undefined, Intl.DateTimeFormat().resolvedOptions().timeZone)
  const timezone = timeZone ?? fallback.timeZone
  const source = timezoneSource ?? fallback.source
  const monthViewport = useRef<HTMLDivElement>(null)
  const currentTime = currentDate.getTime()
  const selectedTime = selectedDate?.getTime()
  useLayoutEffect(() => {
    const viewport = monthViewport.current
    if (!viewport) return
    const anchor = viewport.querySelector("[data-calendar-anchor]")
    if (!anchor) return
    // Move only the inner grid, preserving the page position and subsequent manual scrolling.
    const cell = anchor.getBoundingClientRect()
    const frame = viewport.getBoundingClientRect()
    viewport.scrollLeft += cell.left + cell.width / 2 - frame.left - frame.width / 2
  }, [browserReady, timezoneReady, timezone, viewMode, currentTime, selectedTime])
  const days = useMemo(() => calendarPeriodDays(viewMode, currentDate, timezone), [viewMode, currentDate, timezone])
  const occurrences = useMemo(
    () => visibleCalendarOccurrences(events, days[0]!, shiftCalendarDate(days[days.length - 1]!, 1, timezone), timezone),
    [events, days, timezone],
  )
  const filteredEvents = useMemo(() => {
    const term = searchTerm.trim().toLocaleLowerCase(locale)
    return occurrences.events.filter((event) => !term || `${event.title} ${event.description ?? ""} ${event.location ?? ""}`.toLocaleLowerCase(locale).includes(term))
  }, [occurrences, searchTerm, locale])
  // Explicit account timezone owns grouping/display; browser fallback remains deterministic. Server and
  // first-client render must agree before those browser-specific values exist.
  if (!browserReady || !timezoneReady) return <div className={cn("min-w-0 space-y-4", className)} aria-busy="true" aria-label={t("common.loading", { defaultValue: "Loading" })} data-testid="calendar-workspace-loading"><Skeleton className="h-16 w-full" /><Skeleton className="h-64 w-full" /></div>
  const dayKey = (date: Date) => calendarDayKey(date, timezone)
  const currentKey = dayKey(currentDate)
  const selectedKey = selectedDate && dayKey(selectedDate)
  const anchorKey = selectedKey?.slice(0, 7) === currentKey.slice(0, 7) ? selectedKey : currentKey
  const selectedEvent = occurrences.events.find((event) => event.id === selectedEventId)
  const labelDate = (date: Date) => date.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric", timeZone: timezone })
  const monthYear = currentDate.toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: timezone })
  const modes: Array<{ mode: ViewMode; label: string }> = [
    { mode: "agenda", label: t("calendar.workspace.agenda", { defaultValue: "Agenda" }) },
    { mode: "month", label: t("calendar.workspace.month", { defaultValue: "Month" }) },
    { mode: "week", label: t("calendar.workspace.week", { defaultValue: "Week" }) },
    { mode: "day", label: t("calendar.workspace.day", { defaultValue: "Day" }) },
  ]
  const timeLabel = (event: CalendarEvent) => {
    if (event.allDay) return t("calendar.workspace.allDay", { defaultValue: "All day" })
    const multiDay = dayKey(event.startTime) !== dayKey(event.endTime)
    const options: Intl.DateTimeFormatOptions = { timeZone: timezone, hour: "2-digit", minute: "2-digit", ...(multiDay ? { month: "short", day: "numeric" } : {}) }
    return `${event.startTime.toLocaleString(locale, options)} - ${event.endTime.toLocaleString(locale, options)}`
  }
  const eventButton = (event: CalendarEvent) => (
    <button
      type="button"
      key={event.id}
      onClick={() => onSelectEvent(event.id)}
      aria-pressed={event.id === selectedEventId}
      aria-haspopup="dialog"
      className={cn("flex w-full min-w-0 items-start justify-between gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring", event.id === selectedEventId && "border-primary", event.status === "cancelled" && "text-muted-foreground")}
      data-testid={`calendar-agenda-event-${event.id}`}
    >
      <span className="min-w-0 space-y-1">
        <span className={cn("block break-words text-sm font-medium", event.status === "cancelled" && "line-through")}>{event.title}</span>
        <span className="block text-xs text-muted-foreground">{timeLabel(event)}</span>
        {event.location && <span className="flex items-center gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"><MapPin className="size-3 shrink-0" aria-hidden="true" />{event.location}</span>}
        {event.attendees.length > 0 && <span className="block text-xs text-muted-foreground">{t("calendar.workspace.attendeeCount", { defaultValue: "{{count}} attendees", count: event.attendees.length })}</span>}
      </span>
      {event.status === "cancelled" && <Badge variant="secondary">{t("calendar.workspace.cancelled", { defaultValue: "Cancelled" })}</Badge>}
    </button>
  )
  const agendaDays = days.map((day) => ({ day, events: calendarEventsForDay(filteredEvents, day, timezone) })).filter((entry) => viewMode !== "agenda" || entry.events.length > 0)

  return (
    <div className={cn("min-w-0 space-y-4", className)} data-testid="calendar-workspace">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{monthYear}</h2>
          <p data-testid="calendar-timezone" className="mt-1 break-words text-xs text-muted-foreground">{t(`calendar.workspace.timezoneSource.${source}`, { defaultValue: source === "account" ? "Times shown in {{timezone}} (account setting)" : source === "browser" ? "Times shown in {{timezone}} (browser fallback)" : "Times shown in {{timezone}} (UTC fallback)", timezone })}</p>
          {occurrences.incomplete && <p role="status" className="mt-1 text-xs text-muted-foreground">{t("calendar.workspace.recurrenceUnavailable", { defaultValue: "Some recurring dates could not be displayed. Open the original event to check its recurrence." })}</p>}
          {timezoneNotice && <p role="status" className="mt-1 max-w-lg break-words text-xs text-muted-foreground">{timezoneNotice}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" className="min-h-11" variant="outline" onClick={onToday}>{t("calendar.view.today")}</Button>
          {onCreateEvent && <Button size="sm" className="min-h-11" onClick={onCreateEvent}><Plus className="size-4" />{t("calendar.view.newEvent")}</Button>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("calendar.workspace.view", { defaultValue: "Calendar view" })}>
            {modes.map(({ mode, label }) => <Button key={mode} size="sm" className="min-h-11" variant={viewMode === mode ? "default" : "outline"} aria-pressed={viewMode === mode} onClick={() => onViewModeChange(mode)}>{label}</Button>)}
          </div>
          <div className="flex gap-1">
            <Button size="icon" variant="outline" className="size-11" onClick={onPrevMonth} aria-label={t("calendar.workspace.previous", { defaultValue: "Previous period" })}><ChevronLeft className="size-4" /></Button>
            <Button size="icon" variant="outline" className="size-11" onClick={onNextMonth} aria-label={t("calendar.workspace.next", { defaultValue: "Next period" })}><ChevronRight className="size-4" /></Button>
          </div>
        </div>
        <Input aria-label={t("calendar.events.searchPlaceholder")} placeholder={t("calendar.events.searchPlaceholder")} value={searchTerm} onChange={(event) => onSearchChange(event.target.value)} className="h-11 w-full sm:max-w-64" />
      </div>
      {viewMode === "agenda" && <p className="text-sm text-muted-foreground">{t("calendar.workspace.agendaRange", { defaultValue: "{{start}} to {{end}}", start: labelDate(days[0]!), end: labelDate(days[days.length - 1]!) })}</p>}
      {viewMode === "month" ? (
        <div className="min-w-0 rounded-lg border bg-card">
          <div ref={monthViewport} className="min-w-0 overflow-x-auto p-3" data-testid="calendar-month-grid-scroll">
            <div className="grid min-w-[42rem] grid-cols-7 gap-2">
              {WEEKDAY_KEYS.map((key) => <div key={key} className="py-2 text-center text-xs font-medium text-muted-foreground">{t(`calendar.view.weekdaysShort.${key}`)}</div>)}
              {Array.from({ length: new Date(`${dayKey(days[0]!)}T12:00:00Z`).getUTCDay() }, (_, index) => <div key={`blank-${index}`} aria-hidden />)}
              {days.map((date) => {
                const dayEvents = calendarEventsForDay(filteredEvents, date, timezone)
                return (
                  <div key={dayKey(date)} data-calendar-anchor={dayKey(date) === anchorKey || undefined} className={cn("min-h-28 min-w-0 space-y-1 rounded-md border p-2", selectedDate && dayKey(selectedDate) === dayKey(date) && "border-primary")}>
                    <button type="button" className="flex size-11 items-center justify-center rounded-md text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring" aria-label={labelDate(date)} aria-pressed={selectedDate != null && dayKey(selectedDate) === dayKey(date)} onClick={() => onSelectDate(date)}>{zonedCalendarParts(date, timezone).day}</button>
                    {dayEvents.slice(0, 2).map((event) => <button key={event.id} type="button" onClick={() => onSelectEvent(event.id)} aria-haspopup="dialog" className={cn("block min-h-11 w-full rounded bg-muted p-1 text-left text-xs hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-ring", event.status === "cancelled" && "line-through text-muted-foreground")}><span className="block truncate">{event.title}</span><span className="block text-muted-foreground">{timeLabel(event)}</span></button>)}
                    {dayEvents.length > 2 && <button type="button" className="min-h-11 text-xs text-primary underline" onClick={() => onSelectDate(date)}>{t("calendar.view.moreEvents", { count: dayEvents.length - 2 })}</button>}
                  </div>
                )
              })}
            </div>
          </div>
          {selectedDate && <section className="min-w-0 space-y-2 border-t p-3" aria-label={labelDate(selectedDate)}><h3 className="text-sm font-semibold">{labelDate(selectedDate)}</h3>{calendarEventsForDay(filteredEvents, selectedDate, timezone).map(eventButton)}</section>}
        </div>
      ) : agendaDays.some((entry) => entry.events.length) ? (
        <div className="space-y-5" data-testid="calendar-agenda">
          {agendaDays.map(({ day, events: dayEvents }) => <section key={dayKey(day)} className="space-y-2" aria-label={labelDate(day)}><h3 className="text-sm font-semibold">{labelDate(day)}</h3>{dayEvents.length ? dayEvents.map(eventButton) : <p className="text-sm text-muted-foreground">{t("calendar.view.noEventsScheduled")}</p>}</section>)}
        </div>
      ) : <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-lg border bg-card p-4 text-center text-muted-foreground"><CalendarIcon className="size-6" /><p className="text-sm">{t("calendar.view.noEventsScheduled")}</p></div>}
      {selectedEvent && <EventDetailPanel event={selectedEvent} timeZone={timezone} onClose={() => onSelectEvent(null)} onEdit={onEditEvent && !selectedEvent.seriesId ? () => onEditEvent(selectedEvent.id) : undefined} onDelete={onDeleteEvent && !selectedEvent.seriesId ? () => onDeleteEvent(selectedEvent.id) : undefined} openHref={eventHref?.(selectedEvent.seriesId ?? selectedEvent.id)} />}
    </div>
  )
}
