"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Upload } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { zonedCalendarDay } from "@lumiere/erp-shared/calendar-timezone"
import { useCalendarEvents, useCreateCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { calendarSnapshotParams, MAX_ICS_BYTES, previewCalendarFile, visibleCalendarIndex } from "./ical-import"

type Props = { orgId: bigint; scopeKey: string; timeZone: string }

export function CalendarImport(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  return (
    <Dialog open={open} onOpenChange={next => { if (!saving) setOpen(next) }}>
      <DialogTrigger render={<Button variant="outline" />}>
        <Upload aria-hidden />
        {t("calendar.import.open", { defaultValue: "Import .ics" })}
      </DialogTrigger>
      {open && (
        <ErpModalContent size="form" showCloseButton={!saving}>
          <CalendarImportReview {...props} saving={saving} setSaving={setSaving} onClose={() => setOpen(false)} />
        </ErpModalContent>
      )}
    </Dialog>
  )
}

function CalendarImportReview({ orgId, scopeKey, timeZone, saving, setSaving, onClose }: Props & {
  saving: boolean
  setSaving: (value: boolean) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const query = useCalendarEvents(orgId, undefined, { key: scopeKey, enabled: true })
  const create = useCreateCalendarEvent(orgId)
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCalendarFile>>>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [saved, setSaved] = useState<string[]>([])
  const mounted = useRef(false)
  const submitting = useRef(false)

  // The parent keys the dialog to the session, access scope and timezone.
  // Stop a multi-event import immediately if that scope disappears between requests.
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const inCalendar = useMemo(() => visibleCalendarIndex(query.data ?? [], orgId), [query.data, orgId])
  const pending = preview?.events.filter(event => selected.includes(event.sourceKey) && !saved.includes(event.sourceKey) && !inCalendar(event)) ?? []
  const dateTime = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short", timeZone }), [i18n.language, timeZone])

  async function read(file: File) {
    setError("")
    setSelected([])
    setSaved([])
    setPreview(null)
    if (file.size > MAX_ICS_BYTES) {
      setError(t("calendar.import.large", { defaultValue: "Choose an iCalendar file up to 1 MB." }))
      return
    }
    setReading(true)
    try {
      const result = await previewCalendarFile(await file.text(), timeZone)
      if (!result) setError(t("calendar.import.invalid", { defaultValue: "Choose a valid .ics file with 1 to 300 events." }))
      setPreview(result)
    } catch {
      setError(t("calendar.import.unreadable", { defaultValue: "Unable to preview this file. Check your file and secure connection." }))
    } finally {
      setReading(false)
    }
  }

  async function save() {
    if (submitting.current || !pending.length || !query.isSuccess) return
    submitting.current = true
    setSaving(true)
    setError("")
    try {
      const refreshed = await query.refetch({ throwOnError: true })
      if (!refreshed.isSuccess) throw new Error("Calendar unavailable")
      const alreadyExists = visibleCalendarIndex(refreshed.data, orgId)
      for (const event of pending) {
        if (!mounted.current) return
        if (alreadyExists(event)) continue
        await create.mutateAsync(calendarSnapshotParams(event))
        setSaved(previous => [...previous, event.sourceKey])
      }
      setSelected([])
    } catch {
      setError(t("calendar.import.stopped", { defaultValue: "Import stopped. Check your calendar before retrying. This file may include an event already imported under a different title or time." }))
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <ErpModalHeader>
        <DialogTitle>{t("calendar.import.title", { defaultValue: "Import calendar events" })}</DialogTitle>
        <DialogDescription>
          {t("calendar.import.description", { defaultValue: "Save private copies of selected titles, times and availability. Invitations, notes and future changes stay in the original calendar." })}
        </DialogDescription>
      </ErpModalHeader>
      <ErpModalBody className="space-y-3">
        <label className="block space-y-1">
          <span>{t("calendar.import.file", { defaultValue: "iCalendar file (.ics)" })}</span>
          <Input type="file" accept=".ics,text/calendar" disabled={saving || reading} onChange={e => {
            const file = e.currentTarget.files?.[0]
            if (file) void read(file)
          }} />
        </label>
        <p className="text-sm text-muted-foreground">
          {t("calendar.import.zone", { defaultValue: "Times are shown in {{timeZone}}. Events without a timezone use this zone.", timeZone })}
        </p>
        {reading && <p role="status">{t("calendar.import.reading", { defaultValue: "Reading file…" })}</p>}
        {preview && (
          <>
            {Object.values(preview.skipped).some(Boolean) && (
              <p className="rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding) text-sm">
                {t("calendar.import.excluded", {
                  defaultValue: "Skipped {{cancelled}} cancelled, {{recurring}} recurring, {{duplicate}} duplicate or conflicting, and {{unsupported}} unsupported events. Check times and timezones in the original calendar.",
                  ...preview.skipped,
                })}
              </p>
            )}
            <div className="divide-y">
              {preview.events.map(event => {
                const done = saved.includes(event.sourceKey)
                const exists = inCalendar(event)
                return (
                  <label key={event.sourceKey} className="flex items-start gap-3 py-3">
                    <input type="checkbox" className="mt-1 size-4 shrink-0" disabled={exists || done || saving}
                      checked={!done && !exists && selected.includes(event.sourceKey)}
                      onChange={e => setSelected(e.currentTarget.checked
                        ? [...selected, event.sourceKey]
                        : selected.filter(key => key !== event.sourceKey))}
                    />
                    <span className="min-w-0">
                      <span className="block break-words font-medium">{event.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {event.allday
                          ? t("calendar.import.range", { defaultValue: "All day, {{first}} through {{last}}", first: zonedCalendarDay(event.start, timeZone), last: zonedCalendarDay(new Date(event.stop.getTime() - 1), timeZone) })
                          : dateTime.formatRange(event.start, event.stop)}
                        {" · "}{event.free ? t("calendar.import.free", { defaultValue: "Free" }) : t("calendar.import.busy", { defaultValue: "Busy" })}
                      </span>
                      {(done || exists) && <span className="block text-xs">
                        {done ? t("calendar.import.saved", { defaultValue: "Imported" }) : t("calendar.import.existing", { defaultValue: "Already in calendar" })}
                      </span>}
                    </span>
                  </label>
                )
              })}
            </div>
          </>
        )}
      </ErpModalBody>
      <ErpModalFooter>
        {error ? <p role="alert" className="w-full text-sm text-destructive">{error}</p> : null}
        {saved.length > 0 && <span role="status" className="me-auto self-center">
          {t("calendar.import.count", { defaultValue: "Imported {{count}}", count: saved.length })}
        </span>}
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t("common.close", { defaultValue: "Close" })}</Button>
        <Button type="button" disabled={saving || !query.isSuccess || !pending.length} onClick={() => void save()}>
          {saving ? t("calendar.import.saving", { defaultValue: "Importing…" }) : t("calendar.import.submit", { defaultValue: "Import selected ({{count}})", count: pending.length })}
        </Button>
      </ErpModalFooter>
    </>
  )
}
