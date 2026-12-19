import { parseZonedCalendarInput, zonedCalendarInput } from "@lumiere/erp-shared/calendar-timezone"
import { unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { stbTimestampMicros } from "@lumiere/erp-shared/stb-timestamp"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { FormConfig } from "@lumiere/ui"
import type { Proposal } from "@/app/(modules)/messages/whatsapp-history-types"
import { localCalendarDate } from "../../../lib/calendar-event-range"
import { identityKey } from "../crm/my-activities"
import { eventText, type CalendarEventCells } from "./calendar-event"

// Keep the receipt reference out of descriptions and calendar exports.
export function historyMetadata(itemId: string): string {
  if (!/^[1-9]\d{0,18}$/.test(itemId)) throw new Error("Invalid history reference")
  return "whatsapp-history:" + itemId
}

/** Only approved proposal fields belong in editable forms. Never copy a chat transcript. */
export function historyEventDefaults(proposal: Proposal, timeZone: string) {
  const values = {
    name: proposal.title.trim(),
    location: proposal.store.trim(),
    description: proposal.notes.trim().startsWith("lumiere:activity-block:") ? "" : proposal.notes.trim(),
    privacy: "private",
  }
  if (!localCalendarDate(proposal.date)) return values
  if (!proposal.time) return { ...values, start: proposal.date + "T00:00", allday: true }
  const start = parseZonedCalendarInput(proposal.date + "T" + proposal.time, timeZone)
  if (!start) return values
  const stop = new Date(start.getTime() + 3600_000)
  const end = zonedCalendarInput(stop, timeZone)
  return {
    ...values, start: zonedCalendarInput(start, timeZone),
    stop: parseZonedCalendarInput(end, timeZone)?.getTime() === stop.getTime() ? end : undefined,
  }
}

export function prefillActivity(form: FormConfig, values: { title: string; date?: string; notes?: string }): FormConfig {
  return {
    ...form,
    sections: form.sections.map(section => ({
      ...section,
      fields: section.fields.map(field => {
        if (field.type === "text" && field.name === "summary") return { ...field, defaultValue: values.title.trim() }
        if (field.type === "textarea" && field.name === "note" && values.notes) return { ...field, defaultValue: values.notes.trim() }
        if (field.type === "date" && field.name === "dateDeadline" && localCalendarDate(values.date)) return { ...field, defaultValue: values.date }
        return field
      }),
    })),
  }
}

type ActivityCells = {
  summary?: unknown
  activityTypeId?: unknown
  activity_type_id?: unknown
  dateDeadline?: unknown
  date_deadline?: unknown
}
export type CreatedRow = CalendarEventCells & ActivityCells & { organizationId?: unknown; organization_id?: unknown }
export type HistoryTarget =
  | { module: "calendar"; name: string; start: unknown; stop: unknown; privacy: string; allday: boolean }
  | ({ module: "task" } & ActivityCells)

function matches(row: CreatedRow, expected: HistoryTarget) {
  function sameTime(value: unknown, submitted: unknown) {
    const time = stbTimestampMicros(unwrapSome(value))
    return time !== null && time === stbTimestampMicros(submitted)
  }
  if (expected.module === "calendar") return eventText(row.name) === expected.name && row.privacy === expected.privacy
    && row.allday === expected.allday && sameTime(row.start, expected.start) && sameTime(row.stop, expected.stop)
  const type = parseStrictU64(row.activityTypeId ?? row.activity_type_id)
  return Boolean(type) && type === parseStrictU64(expected.activityTypeId)
    && eventText(row.summary) === expected.summary && sameTime(row.dateDeadline ?? row.date_deadline, expected.dateDeadline)
}

// The create commands return no record ID. Require exactly one new, visible,
// matching row owned by the actor. A missing receipt must never retry the save.
export async function saveHistoryDraft(options: {
  actor: string
  organizationId: bigint
  target: HistoryTarget
  current: () => boolean
  read: () => Promise<readonly CreatedRow[]>
  verify: () => Promise<unknown>
  create: () => Promise<void>
  receipt: (id: string) => Promise<unknown>
}) {
  const before = new Set((await options.read()).map(row => String(row.id)))
  if (!options.current()) throw new Error("Calendar scope changed")
  await options.verify()
  if (!options.current()) throw new Error("Calendar scope changed")
  await options.create()
  try {
    if (!options.current()) return false
    const fresh = await options.read()
    const rows = fresh.filter(row => parseStrictU64(row.id) && !before.has(String(row.id))
      && parseStrictU64(row.organizationId ?? row.organization_id) === options.organizationId
      && identityKey(row.userId ?? row.user_id) === identityKey(options.actor)
      && matches(row, options.target))
    if (rows.length !== 1 || !options.current()) return false
    return (await options.receipt(String(rows[0]!.id))) !== false
  } catch {
    return false
  }
}
