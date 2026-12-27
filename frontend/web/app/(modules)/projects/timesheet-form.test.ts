import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { TFunction } from "i18next"
import { logTimesheetForm } from "@lumiere/ui/lib/projects-form-configs"
import { calendarDayKey } from "@lumiere/ui/lib/calendar-dates"
import { toLogTimesheetParams } from "@/lib/projects-create-params"

const identityT = ((key: string, options?: { defaultValue?: string }) =>
  options?.defaultValue ?? key) as unknown as TFunction

describe("logTimesheetForm and toLogTimesheetParams", () => {
  it("requires date and hours, defaults date to today's local date, and rejects non-positive hours", () => {
    const form = logTimesheetForm(identityT)
    const fields = form.sections.flatMap((section) => section.fields)
    const dateField = fields.find((field) => field.name === "date")
    const hoursField = fields.find((field) => field.name === "unitAmount")

    assert.equal(dateField?.required, true)
    assert.equal(dateField?.defaultValue, calendarDayKey(new Date()))

    assert.equal(hoursField?.required, true)
    assert.ok(hoursField?.validation?.custom?.(0))
    assert.ok(hoursField?.validation?.custom?.(-1))
    assert.ok(hoursField?.validation?.custom?.(""))
    assert.equal(hoursField?.validation?.custom?.(0.25), null)
    assert.equal(hoursField?.validation?.custom?.(2.5), null)
  })

  it("returns null from toLogTimesheetParams when date is blank or hours are 0, and succeeds with valid inputs", () => {
    const base = {
      projectId: "10",
      employeeId: "20",
      encodingUomId: "3",
      currencyId: "1",
    }

    assert.equal(toLogTimesheetParams({ ...base, date: "", unitAmount: 2 }), null)
    assert.equal(toLogTimesheetParams({ ...base, date: "2026-12-27", unitAmount: 0 }), null)
    assert.equal(toLogTimesheetParams({ ...base, date: "2026-12-27", unitAmount: -0.5 }), null)

    const valid = toLogTimesheetParams({ ...base, date: "2026-12-27", unitAmount: 1.5 })
    assert.notEqual(valid, null)
    assert.equal(valid?.unitAmount, 1.5)
    assert.equal(valid?.projectId, 10n)
  })
})
