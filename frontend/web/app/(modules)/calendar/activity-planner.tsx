"use client"

import Link from "next/link"
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { zonedCalendarDay, zonedCalendarInput } from "@lumiere/erp-shared/calendar-timezone"
import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { useTranslation } from "@lumiere/i18n"
import { useCreateCalendarEvent, useUpdateCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { calendarEventHref, eventDate, eventInputValue, eventText, eventTimestampLabel, type CalendarEventCells } from "./calendar-event"
import { activityBlockParams, blockRange, busyRanges, overlapsBusyTime, ownedBlocks, plannableActivities, suggestStarts, type PlannerActivity } from "./activity-block"
import { plannerAvailability, providerNames, type SyncScope } from "./calendar-sync"

type Sources = { events: CalendarEventCells[]; activities: PlannerActivity[] }
interface PlannerProps extends Sources {
  orgId: bigint
  identity: string
  timeZone: string
  initialDay: string
  initialActivity: string
  initialBlock?: string
  syncScope?: SyncScope | null
  canWrite: boolean
  refresh: () => Promise<Sources | null>
  close: (day?: string) => void
}

export function ActivityPlanner({ identity, orgId, timeZone, initialDay, initialActivity, initialBlock, syncScope, events, activities, canWrite, refresh, close }: PlannerProps) {
  const { t, i18n } = useTranslation()
  const activityPicker = useId()
  const create = useCreateCalendarEvent(orgId)
  const update = useUpdateCalendarEvent(orgId)
  const choices = useMemo(() => plannableActivities(activities, identity), [activities, identity])
  const [activityId, setActivityId] = useState(initialActivity)
  const activity = choices.find(row => String(row.id) === activityId)
  const blocks = ownedBlocks(events, identity, activityId)
  const [movingId, setMovingId] = useState(initialBlock)
  const moving = blocks.find(row => String(row.id) === movingId)
  const [now, setNow] = useState(() => new Date())
  const [day, setDay] = useState(() => moving ? eventInputValue(moving.start, timeZone).slice(0, 10) : [initialDay, zonedCalendarDay(now, timeZone)].sort()[1]!)
  const [time, setTime] = useState(() => moving ? eventInputValue(moving.start, timeZone).slice(11) : "")
  const [minutes, setMinutes] = useState(() => moving ? duration(moving) : "30")
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const active = useRef(true)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const [external, setExternal] = useState<{ day: string; data: Awaited<ReturnType<typeof plannerAvailability>> | null }>()
  const [retry, setRetry] = useState(0)
  const [localOnlyDay, setLocalOnlyDay] = useState<string>()
  useEffect(() => {
    if (!syncScope || !day) return
    const controller = new AbortController()
    void plannerAvailability(syncScope, day, timeZone, controller.signal).then(
      data => { if (!controller.signal.aborted) setExternal({ day, data }) },
      () => { if (!controller.signal.aborted) setExternal({ day, data: null }) },
    )
    return () => controller.abort()
  }, [day, syncScope, timeZone, retry])
  const checking = syncScope && Boolean(day) && external?.day !== day
  const remoteError = syncScope && !checking && !external?.data
  const localOnly = remoteError && day === localOnlyDay
  const busy = useMemo(() => {
    const local = busyRanges(events, identity, movingId)
    if (!local || checking || (remoteError && !localOnly)) return null
    return local.concat(external?.data?.busy ?? [])
  }, [events, identity, movingId, checking, remoteError, localOnly, external])
  const suggested = useMemo(() => busy ? suggestStarts(day, Number(minutes), timeZone, busy, now) : [], [busy, day, minutes, timeZone, now])
  const range = blockRange(day, time, Number(minutes), timeZone)
  const conflicts = busy && range && overlapsBusyTime(range, busy)
  const due = eventDate(unwrapSome(activity?.dateDeadline ?? activity?.date_deadline))
  // The activity form stores a date-only deadline at UTC midnight.
  const dueDay = due?.toISOString().slice(0, 10)
  const unavailable = !busy || Boolean(movingId && (!moving || !canWrite))
  const ready = !saving && activity && !unavailable && !conflicts && range && range.start >= now
  const unavailableText = t("calendar.plan.unavailable", { defaultValue: "Could not verify this activity or its availability. Refresh the calendar and try again." })
  const conflictText = t("calendar.plan.conflict", { defaultValue: "That time overlaps a busy event. Choose another start." })

  function move(block?: CalendarEventCells) {
    setMovingId(block ? String(block.id) : undefined)
    if (block) {
      const start = eventInputValue(block.start, timeZone)
      setDay(start.slice(0, 10))
      setTime(start.slice(11))
      setMinutes(duration(block))
    } else {
      setTime("")
    }
    setError(undefined)
  }

  async function save() {
    if (!ready || !range) return
    setSaving(true)
    setError(undefined)
    try {
      const [fresh, available] = await Promise.all([refresh(), syncScope && !localOnly
        ? plannerAvailability(syncScope, day, timeZone).catch(() => undefined) : null])
      if (!active.current) return
      if (available === undefined) {
        setExternal({ day, data: null })
        return
      }
      if (available) setExternal({ day, data: available })
      const clock = new Date()
      setNow(clock)
      const rechecked = fresh && busyRanges(fresh.events, identity, movingId)
      if (!fresh || !rechecked || !plannableActivities(fresh.activities, identity).some(row => String(row.id) === activityId)) {
        setError(unavailableText)
        return
      }
      if (range.start < clock) return
      if (overlapsBusyTime(range, rechecked) || overlapsBusyTime(range, available?.busy ?? [])) {
        setError(conflictText)
        return
      }
      const params = activityBlockParams(activityId, identity, range)
      if (!params) {
        setError(unavailableText)
        return
      }
      if (movingId) {
        const original = ownedBlocks(fresh.events, identity, activityId).find(row => String(row.id) === movingId)
        if (!original || !moving || eventDate(original.start)?.getTime() !== eventDate(moving.start)?.getTime()
          || eventDate(original.stop)?.getTime() !== eventDate(moving.stop)?.getTime()) {
          setError(unavailableText)
          return
        }
        await update.mutateAsync({ eventId: movingId, params: { start: params.start, stop: params.stop } })
      } else {
        await create.mutateAsync(params)
      }
      if (active.current) close(day)
    } catch {
      if (active.current) setError(t("calendar.plan.saveFailed", { defaultValue: "Could not confirm the reservation. Check the calendar before trying again." }))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close() }}>
      <ErpModalContent size="form" showCloseButton={!saving}>
        <ErpModalHeader>
          <DialogTitle>{t("calendar.plan.title", { defaultValue: "Reserve time for an activity" })}</DialogTitle>
          <DialogDescription>
            {t("calendar.plan.help", { defaultValue: "This creates a private Work review event on your Lumière calendar. The activity deadline stays the same." })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {!choices.length ? <p>{t("calendar.plan.empty", { defaultValue: "You have no open activities to schedule." })}</p> : (
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div className="grid gap-1.5">
                <label htmlFor={activityPicker}>{t("calendar.plan.activity", { defaultValue: "My open activities" })}</label>
                <Select disabled={saving} value={activity ? activityId : ""} onValueChange={value => { setActivityId(value); move() }}>
                  <SelectTrigger id={activityPicker}>
                    <SelectValue placeholder={t("calendar.plan.select", { defaultValue: "Choose an activity" })} />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map(row => <SelectItem key={String(row.id)} value={String(row.id)}>#{String(row.id)} · {eventText(row.summary)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {activityId && !activity && <p role="alert">{unavailableText}</p>}
              {blocks.map(block => (
                <div key={String(block.id)} className="flex flex-wrap items-center justify-between gap-2">
                  <Link className="text-primary underline" href={calendarEventHref(block) ?? "/calendar"}>
                    {eventTimestampLabel(block.start, i18n.language, timeZone)}
                  </Link>
                  {canWrite && (
                    <Button size="sm" variant="outline" type="button" onClick={() => move(moving === block ? undefined : block)}>
                      {moving === block ? t("calendar.plan.addAnother", { defaultValue: "Add another block" }) : t("calendar.plan.move", { defaultValue: "Move this block" })}
                    </Button>
                  )}
                </div>
              ))}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="grid min-w-0 gap-1.5">{t("calendar.plan.date", { defaultValue: "Date" })}
                  <Input type="date" min={zonedCalendarDay(now, timeZone)} value={day} onChange={event => { setDay(event.target.value); setLocalOnlyDay(undefined); setError(undefined) }} />
                </label>
                <label className="grid min-w-0 gap-1.5">{t("calendar.plan.start", { defaultValue: "Start" })}
                  <Input type="time" value={time} onChange={event => { setTime(event.target.value); setError(undefined) }} />
                </label>
                <label className="grid min-w-0 gap-1.5">{t("calendar.plan.minutes", { defaultValue: "Minutes" })}
                  <Input type="number" min={1} max={1440} value={minutes} onChange={event => { setMinutes(event.target.value); setError(undefined) }} />
                </label>
              </div>
              <div className="space-y-2">
                <p className="text-muted-foreground">{t("calendar.plan.suggestions", { defaultValue: "Suggested starts from 08:00 to 17:00 · {{timezone}}", timezone: timeZone })}</p>
                {checking && <p role="status">{t("calendar.sync.checking", { defaultValue: "Checking calendar…" })}</p>}
                {remoteError && day && (
                  <div className="space-y-2">
                    <p role="status">{t("calendar.sync.localWarning", { defaultValue: "External availability is unavailable. A reservation made using Lumière alone may sync later if enabled." })}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" type="button" size="sm" onClick={() => { setExternal(undefined); setLocalOnlyDay(undefined); setRetry(value => value + 1) }}>
                        {t("calendar.sync.retryAvailability", { defaultValue: "Retry calendar availability" })}
                      </Button>
                      {!localOnly && <Button variant="outline" type="button" size="sm" onClick={() => setLocalOnlyDay(day)}>
                        {t("calendar.sync.localOnly", { defaultValue: "Use Lumière availability only" })}
                      </Button>}
                    </div>
                  </div>
                )}
                {!checking && external?.data?.provider && (
                  <p>{t("calendar.sync.includes", { defaultValue: "Includes busy times from {{provider}}", provider: providerNames[external.data.provider] })}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {suggested.map(value => (
                    <Button type="button" variant={value === time ? "default" : "outline"} size="sm" key={value} onClick={() => { setTime(value); setError(undefined) }}>{value}</Button>
                  ))}
                  {!suggested.length && !unavailable && <span>{t("calendar.plan.none", { defaultValue: "No suggestions for this day. Try a different date or enter a start time." })}</span>}
                </div>
                {events.some(e => e.recurrency) && <p className="text-muted-foreground">{t("calendar.plan.series", { defaultValue: "Check repeating meetings separately. Only visible occurrences are checked." })}</p>}
                {dueDay && <p>{t("calendar.plan.due", { defaultValue: "Due {{day}}", day: dueDay })}</p>}
                {range && <p>{t("calendar.plan.ends", { defaultValue: "Ends {{end}}", end: zonedCalendarInput(range.stop, timeZone).replace("T", " ") })}</p>}
                {range && dueDay && zonedCalendarDay(new Date(range.stop.getTime() - 1), timeZone) > dueDay && <p role="status">{t("calendar.plan.late", { defaultValue: "This block finishes after the activity’s due date." })}</p>}
              </div>
              <p role="alert" className="text-destructive">
                {error ?? (checking || (remoteError && !localOnly) ? "" : unavailable ? unavailableText : conflicts ? conflictText : time && (!range || range.start < now)
                  ? t("calendar.plan.invalid", { defaultValue: "Use a future start and a duration of 1–1,440 minutes." }) : "")}
              </p>
            </fieldset>
          )}
        </ErpModalBody>
        <ErpModalFooter>
          <Button variant="outline" disabled={saving} onClick={() => close()}>{t("common.cancel", { defaultValue: "Cancel" })}</Button>
          <Button disabled={!ready} onClick={() => void save()}>{movingId ? t("calendar.plan.move", { defaultValue: "Move this block" }) : t("calendar.plan.reserve", { defaultValue: "Reserve time" })}</Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

function duration(block: CalendarEventCells): string {
  const start = eventDate(block.start)
  const stop = eventDate(block.stop)
  return start && stop ? String((stop.getTime() - start.getTime()) / 60_000) : "30"
}
