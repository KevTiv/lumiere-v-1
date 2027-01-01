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
  const todayKey = dayKey(new Date())
  const currentKey = dayKey(currentDate)
  const selectedKey = selectedDate && dayKey(selectedDate)
  const anchorKey = selectedKey?.slice(0, 7) === currentKey.slice(0, 7) ? selectedKey : currentKey
  const selectedEvent = occurrences.events.find((event) => event.id === selectedEventId)
  const labelDate = (date: Date) => date.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric", timeZone: timezone })
  const shortWeekday = (date: Date) => date.toLocaleDateString(locale, { weekday: "short", timeZone: timezone })
  const formatHourSlot = (hour: number) => `${String(hour).padStart(2, "0")}:00`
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
  const eventButton = (event: CalendarEvent, compact = false) => (
    <Button
      type="button"
      variant="ghost"
      key={event.id}
      onClick={() => onSelectEvent(event.id)}
      aria-pressed={event.id === selectedEventId}
      aria-haspopup="dialog"
      className={cn(
        "flex h-auto w-full min-w-0 items-start justify-between gap-2 rounded-(--control-radius) border border-border bg-card text-left font-normal whitespace-normal transition-colors hover:bg-muted/50",
        compact ? "px-2 py-1.5" : "px-(--panel-padding) py-(--item-padding)",
        event.id === selectedEventId && "border-primary ring-1 ring-primary/30",
        event.status === "cancelled" && "text-muted-foreground",
      )}
      data-testid={`calendar-agenda-event-${event.id}`}
    >
      <span className="min-w-0 space-y-0.5">
        <span className={cn("block break-words font-medium", compact ? "text-xs" : "text-sm", event.status === "cancelled" && "line-through")}>{event.title}</span>
        <span className="block text-xs text-muted-foreground tabular-nums">{timeLabel(event)}</span>
        {!compact && event.location && <span className="flex items-center gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"><MapPin className="size-3.5 shrink-0" aria-hidden="true" />{event.location}</span>}
        {!compact && event.attendees.length > 0 && <span className="block text-xs text-muted-foreground">{t("calendar.workspace.attendeeCount", { defaultValue_one: "{{count}} attendee", defaultValue_other: "{{count}} attendees", count: event.attendees.length })}</span>}
      </span>
      {event.status === "cancelled" && <Badge variant="secondary" className="shrink-0">{t("calendar.workspace.cancelled", { defaultValue: "Cancelled" })}</Badge>}
    </Button>
  )
  const periodDayEntries = days.map((day) => ({ day, key: dayKey(day), events: calendarEventsForDay(filteredEvents, day, timezone) }))
  const agendaDays = periodDayEntries.filter((entry) => entry.events.length > 0)

  const renderWeekView = () => (
    <div className="min-w-0 overflow-hidden rounded-(--panel-radius) border border-border bg-card" data-testid="calendar-week-grid">
      <div className="min-w-0 overflow-x-auto">
        <div className="grid min-w-[48rem] grid-cols-7 divide-x divide-border">
          {periodDayEntries.map(({ day, key, events: dayEvents }) => {
            const isToday = key === todayKey
            const isSelected = selectedDate != null && dayKey(selectedDate) === key
            const allDayItems = dayEvents.filter((event) => event.allDay || dayKey(event.startTime) !== key)
            const timedItems = dayEvents.filter((event) => !event.allDay && dayKey(event.startTime) === key)
            return (
              <section
                key={key}
                aria-label={labelDate(day)}
                className={cn("flex min-h-72 min-w-0 flex-col", isToday && "bg-primary/[0.03]")}
              >
                <div className={cn("flex items-center justify-between gap-1 border-b border-border px-2 py-2", isSelected && "bg-accent/40")}>
                  <span className="text-xs font-medium text-muted-foreground">{shortWeekday(day)}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={labelDate(day)}
                    aria-pressed={isSelected}
                    aria-current={isToday ? "date" : undefined}
                    onClick={() => onSelectDate(day)}
                    className={cn(
                      "size-7 rounded-full text-xs font-medium pointer-coarse:size-11",
                      isToday && "bg-primary text-primary-foreground ring-2 ring-primary/30 hover:bg-primary/90 hover:text-primary-foreground",
                      !isToday && isSelected && "bg-accent text-accent-foreground",
                    )}
                  >
                    {zonedCalendarParts(day, timezone).day}
                  </Button>
                </div>
                {allDayItems.length > 0 && (
                  <div className="space-y-1 border-b border-divider bg-muted/30 p-1.5">
                    {allDayItems.map((event) => eventButton(event, true))}
                  </div>
                )}
                <div className="flex-1 space-y-1.5 p-1.5">
                  {timedItems.map((event) => eventButton(event, true))}
                  {dayEvents.length === 0 && (
                    <p className="px-1 py-2 text-xs text-muted-foreground">—</p>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )

  const renderDayView = () => {
    const entry = periodDayEntries[0]
    if (!entry) return null
    const { day, key, events: dayEvents } = entry
    const isToday = key === todayKey
    const allDayItems = dayEvents.filter((event) => event.allDay || dayKey(event.startTime) !== key)
    const timedByHour = new Map<number, CalendarEvent[]>()
    for (const event of dayEvents) {
      if (event.allDay || dayKey(event.startTime) !== key) continue
      const hour = zonedCalendarParts(event.startTime, timezone).hour
      const bucket = timedByHour.get(hour)
      if (bucket) bucket.push(event)
      else timedByHour.set(hour, [event])
    }
    const hourSet = new Set<number>([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    for (const hour of timedByHour.keys()) hourSet.add(hour)
    const hours = Array.from(hourSet).sort((a, b) => a - b)

    return (
      <section
        aria-label={labelDate(day)}
        data-testid="calendar-day-schedule"
        className="min-w-0 overflow-hidden rounded-(--panel-radius) border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">{labelDate(day)}</h3>
            {isToday && (
              <Badge variant="default" className="text-xs">
                {t("calendar.view.today")}
              </Badge>
            )}
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {dayEvents.length}
          </span>
        </div>
        {dayEvents.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
            <CalendarIcon className="size-5" />
            <p className="text-sm">{t("calendar.view.noEventsScheduled")}</p>
          </div>
        ) : (
          <>
            {allDayItems.length > 0 && (
              <div className="grid grid-cols-[4.5rem_1fr] gap-3 border-b border-border bg-muted/25 px-4 py-2.5">
                <span className="pt-1 text-xs font-medium text-muted-foreground">
                  {t("calendar.workspace.allDay", { defaultValue: "All day" })}
                </span>
                <div className="min-w-0 space-y-1.5">
                  {allDayItems.map((event) => eventButton(event))}
                </div>
              </div>
            )}
            <div className="divide-y divide-border/70">
              {hours.map((hour) => {
                const slotEvents = timedByHour.get(hour) ?? []
                return (
                  <div
                    key={hour}
                    className={cn(
                      "grid grid-cols-[4.5rem_1fr] gap-3 px-4 py-2",
                      slotEvents.length > 0 ? "min-h-14" : "min-h-10",
                    )}
                  >
                    <span className="pt-0.5 text-xs text-muted-foreground tabular-nums">
                      {formatHourSlot(hour)}
                    </span>
                    <div className="min-w-0 space-y-1.5">
                      {slotEvents.map((event) => eventButton(event))}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </section>
    )
  }

  return (
    <div className={cn("min-w-0 space-y-4", className)} data-testid="calendar-workspace">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{monthYear}</h2>
          <p data-testid="calendar-timezone" className="mt-1 break-words text-xs text-muted-foreground">{t(`calendar.workspace.timezoneSource.${source}`, { defaultValue: source === "account" ? "Times shown in {{timezone}} (account setting)" : source === "browser" ? "Times shown in {{timezone}} (browser fallback)" : "Times shown in {{timezone}} (UTC fallback)", timezone })}</p>
          {occurrences.incomplete && <p role="status" className="mt-1 text-xs text-muted-foreground">{t("calendar.workspace.recurrenceUnavailable", { defaultValue: "Some recurring dates could not be displayed. Open the original event to check its recurrence." })}</p>}
          {timezoneNotice && <p role="status" className="mt-1 max-w-lg break-words text-xs text-muted-foreground">{timezoneNotice}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={onToday}>{t("calendar.view.today")}</Button>
          {onCreateEvent && <Button size="sm" onClick={onCreateEvent}><Plus className="size-4" />{t("calendar.view.newEvent")}</Button>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex h-8 w-fit min-w-0 max-w-full items-center rounded-(--control-radius) border border-border bg-muted/60 pointer-coarse:h-11"
            role="group"
            aria-label={t("calendar.workspace.view", { defaultValue: "Calendar view" })}
          >
            {modes.map(({ mode, label }) => (
              <Button
                key={mode}
                type="button"
                variant="ghost"
                size="sm"
                className={
                  viewMode === mode
                    ? "h-8 pointer-coarse:min-h-11 rounded-[calc(var(--control-radius)-1px)] bg-card px-2.5 text-sm font-medium text-foreground shadow-xs hover:bg-card"
                    : "h-8 pointer-coarse:min-h-11 rounded-[calc(var(--control-radius)-1px)] px-2.5 text-sm font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                }
                aria-pressed={viewMode === mode}
                onClick={() => onViewModeChange(mode)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex gap-1">
            <Button size="icon-sm" variant="outline" className="size-8 pointer-coarse:size-11" onClick={onPrevMonth} aria-label={t("calendar.workspace.previous", { defaultValue: "Previous period" })}><ChevronLeft className="size-4" /></Button>
            <Button size="icon-sm" variant="outline" className="size-8 pointer-coarse:size-11" onClick={onNextMonth} aria-label={t("calendar.workspace.next", { defaultValue: "Next period" })}><ChevronRight className="size-4" /></Button>
          </div>
        </div>
        <Input aria-label={t("calendar.events.searchPlaceholder")} placeholder={t("calendar.events.searchPlaceholder")} value={searchTerm} onChange={(event) => onSearchChange(event.target.value)} className="h-8 w-full pointer-coarse:min-h-11 sm:max-w-64" />
      </div>
      {viewMode === "agenda" && <p className="text-sm text-muted-foreground">{t("calendar.workspace.agendaRange", { defaultValue: "{{start}} to {{end}}", start: labelDate(days[0]!), end: labelDate(days[days.length - 1]!) })}</p>}
      {viewMode === "month" ? (
        <div className="min-w-0 rounded-(--panel-radius) border border-border bg-card">
          <div ref={monthViewport} className="min-w-0 overflow-x-auto p-(--panel-padding)" data-testid="calendar-month-grid-scroll">
            <div className="grid min-w-[42rem] grid-cols-7 gap-2">
              {WEEKDAY_KEYS.map((key) => <div key={key} className="py-1.5 text-center text-xs font-medium text-muted-foreground">{t(`calendar.view.weekdaysShort.${key}`)}</div>)}
              {Array.from({ length: new Date(`${dayKey(days[0]!)}T12:00:00Z`).getUTCDay() }, (_, index) => <div key={`blank-${index}`} aria-hidden />)}
              {days.map((date) => {
                const key = dayKey(date)
                const isToday = key === todayKey
                const isSelected = selectedDate != null && dayKey(selectedDate) === key
                const dayEvents = calendarEventsForDay(filteredEvents, date, timezone)
                return (
                  <div
                    key={key}
                    data-calendar-anchor={key === anchorKey || undefined}
                    data-calendar-today={isToday || undefined}
                    className={cn(
                      "min-h-28 min-w-0 space-y-1 rounded-md border p-1.5 transition-colors",
                      isSelected ? "border-primary bg-primary/5" : isToday ? "border-primary/50 bg-primary/[0.03]" : "border-border",
                    )}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className={cn(
                        "size-7 rounded-full text-xs font-medium pointer-coarse:size-11",
                        isToday && "bg-primary text-primary-foreground ring-2 ring-primary/30 hover:bg-primary/90 hover:text-primary-foreground",
                        !isToday && isSelected && "bg-accent text-accent-foreground",
                      )}
                      aria-label={labelDate(date)}
                      aria-pressed={isSelected}
                      aria-current={isToday ? "date" : undefined}
                      onClick={() => onSelectDate(date)}
                    >
                      {zonedCalendarParts(date, timezone).day}
                    </Button>
                    {dayEvents.slice(0, 2).map((event) => (
                      <Button
                        key={event.id}
                        type="button"
                        variant="ghost"
                        onClick={() => onSelectEvent(event.id)}
                        aria-haspopup="dialog"
                        className={cn(
                          "flex h-auto w-full flex-col items-start justify-start gap-0 rounded bg-muted/80 px-1.5 py-1 text-left text-xs font-normal whitespace-normal hover:bg-muted pointer-coarse:min-h-11",
                          event.status === "cancelled" && "line-through text-muted-foreground",
                        )}
                      >
                        <span className="block w-full truncate">{event.title}</span>
                        <span className="block text-xs text-muted-foreground tabular-nums">{timeLabel(event)}</span>
                      </Button>
                    ))}
                    {dayEvents.length > 2 && (
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto px-1 py-0.5 text-xs pointer-coarse:min-h-11"
                        onClick={() => onSelectDate(date)}
                      >
                        {t("calendar.view.moreEvents", { count: dayEvents.length - 2 })}
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          {selectedDate && <section className="min-w-0 space-y-2 border-t p-(--panel-padding)" aria-label={labelDate(selectedDate)}><h3 className="text-sm font-semibold">{labelDate(selectedDate)}</h3>{calendarEventsForDay(filteredEvents, selectedDate, timezone).map((event) => eventButton(event))}</section>}
        </div>
      ) : viewMode === "week" ? (
        renderWeekView()
      ) : viewMode === "day" ? (
        renderDayView()
      ) : agendaDays.length > 0 ? (
        <div className="space-y-5" data-testid="calendar-agenda">
          {agendaDays.map(({ day, key, events: dayEvents }) => (
            <section key={key} className="space-y-2" aria-label={labelDate(day)}>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold">{labelDate(day)}</h3>
                {key === todayKey && <Badge variant="default" className="text-xs">{t("calendar.view.today")}</Badge>}
              </div>
              {dayEvents.map((event) => eventButton(event))}
            </section>
          ))}
        </div>
      ) : <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) text-center text-muted-foreground"><CalendarIcon className="size-5" /><p className="text-sm">{t("calendar.view.noEventsScheduled")}</p></div>}
      {selectedEvent && <EventDetailPanel event={selectedEvent} timeZone={timezone} onClose={() => onSelectEvent(null)} onEdit={onEditEvent && !selectedEvent.seriesId ? () => onEditEvent(selectedEvent.id) : undefined} onDelete={onDeleteEvent && !selectedEvent.seriesId ? () => onDeleteEvent(selectedEvent.id) : undefined} openHref={eventHref?.(selectedEvent.seriesId ?? selectedEvent.id)} />}
    </div>
  )
}
