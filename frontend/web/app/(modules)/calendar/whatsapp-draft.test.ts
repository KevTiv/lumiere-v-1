import assert from "node:assert/strict"
import test from "node:test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import type { Proposal } from "@/app/(modules)/messages/whatsapp-history-types"
import { newCalendarEventForm } from "../../../../packages/ui/src/lib/calendar-form-configs"
import { newActivityForm } from "../../../../packages/ui/src/lib/crm-form-configs"
import { toCreateCalendarEventParams } from "../../../lib/calendar-create-params"
import { toCreateActivityParams } from "../../../lib/crm-create-params"
import { historyEventDefaults, historyMetadata, prefillActivity, saveHistoryDraft, type CreatedRow, type HistoryTarget } from "./whatsapp-draft"

const t = ((key: string) => key) as Parameters<typeof newActivityForm>[0]
const proposal: Proposal = {
  module: "calendar", title: " Check register ", date: "2027-03-14", time: "01:30",
  store: "Main branch", notes: "Approved note", amount: "201", currency: "USD",
  quantity: "", item: "", contactId: "19", reference: "receipt-45",
}
const zone = "America/New_York"

test("calendar and activity receipts share an exact hidden marker on the reducer wire", () => {
  const metadata = historyMetadata("9007199254740993")
  for (const type of ["CreateCalendarEventParams", "CreateActivityParams"]) {
    assert.deepEqual(stdbParamsToJson({ metadata }, type).metadata, { some: "whatsapp-history:9007199254740993" })
  }
  assert.throws(() => historyMetadata("8-other"))
})

function values(form: ReturnType<typeof newActivityForm>) {
  return Object.fromEntries(form.sections.flatMap(section => section.fields.map(field => [field.name, field.defaultValue])))
}
function draft(source: Proposal) {
  return values(newCalendarEventForm(t, historyEventDefaults(source, zone), "create", zone))
}

test("event drafts use private editable calendar fields and omit people, amounts and chat text", () => {
  const submitted = toCreateCalendarEventParams(draft(proposal), zone)!
  assert.equal(submitted.name, "Check register")
  assert.equal(submitted.privacy, "private")
  assert.equal(submitted.location, "Main branch")
  assert.equal(submitted.description, "Approved note")
  assert.deepEqual(submitted.partnerIds, [])
  assert.equal(submitted.start.microsSinceUnixEpoch, BigInt(Date.parse("2027-03-14T06:30Z")) * 1000n)
  assert.equal(submitted.stop.microsSinceUnixEpoch, BigInt(Date.parse("2027-03-14T07:30Z")) * 1000n)
  assert.equal(draft({ ...proposal, notes: "lumiere:activity-block:v1:7" }).description, "")
})

test("date-only proposals become single-day drafts and unknown or nonexistent times need review", () => {
  const day = draft({ ...proposal, time: "" })
  assert.equal(day.allday, true)
  assert.equal(day.allDayStart, proposal.date)
  assert.equal(day.allDayEnd, proposal.date)
  assert.equal(toCreateCalendarEventParams(draft({ ...proposal, date: "" }), zone), null)
  assert.equal(toCreateCalendarEventParams(draft({ ...proposal, time: "02:30" }), zone), null)
})

test("approved tasks prefill the activity form without changing the authorized type or assigning another person", () => {
  const initial = newActivityForm(t, [{ value: "11", label: "Review" }])
  const activity = toCreateActivityParams(values(prefillActivity(initial, proposal)))!
  assert.equal(activity.activityTypeId, 11n)
  assert.equal(activity.summary, "Check register")
  assert.equal(activity.note, "Approved note")
  assert.equal(activity.assignedTo, undefined)
  assert.equal(activity.target, undefined)
  assert.equal(activity.dateDeadline?.microsSinceUnixEpoch, BigInt(Date.parse(proposal.date)) * 1000n)
  assert.equal(values(initial).summary, undefined)
})

const actor = "ab".repeat(32)
const target: HistoryTarget = { module: "calendar", ...toCreateCalendarEventParams(draft(proposal), zone)! }
const row = { ...target, organizationId: "7", userId: actor, id: "9007199254740993" }

function attempt(fresh: CreatedRow[], expected: HistoryTarget = target) {
  const log: string[] = []
  const options = {
    actor, organizationId: 7n, target: expected, current: () => true,
    read: async () => { log.push("read"); return log.length === 1 ? [{ ...row, id: "1" }] : fresh },
    verify: async () => { log.push("verify") },
    create: async () => { log.push("create") },
    receipt: async (id: string) => { log.push(id) },
  }
  return { options, log }
}

test("verify the reservation immediately before create and link only the unique new matching authorized row", async () => {
  const { options, log } = attempt([
    { ...row, id: "1" }, { ...row, id: "2", userId: "cd".repeat(32) }, { ...row, id: "3", organizationId: "8" },
    { ...row, id: "4", name: "Other" }, row,
  ])
  assert.equal(await saveHistoryDraft(options), true)
  assert.deepEqual(log, ["read", "verify", "create", "read", row.id])
  const task: HistoryTarget = { module: "task", activityTypeId: 11n, summary: "Check register", dateDeadline: proposal.date }
  const taskAttempt = attempt([{ id: "5", organizationId: 7n, userId: actor, ...task }], task)
  assert.equal(await saveHistoryDraft(taskAttempt.options), true)
  assert.equal(taskAttempt.log.at(-1), "5")
})

test("stale approvals and scope changes prevent writes, ambiguous or failed receipts never retry creation", async () => {
  const { options, log } = attempt([row])
  await assert.rejects(saveHistoryDraft({ ...options, verify: async () => { throw new Error("expired") } }))
  await assert.rejects(saveHistoryDraft({ ...options, current: () => false }))
  assert.equal(log.includes("create"), false)
  const ambiguous = attempt([row, { ...row, id: "6" }])
  assert.equal(await saveHistoryDraft(ambiguous.options), false)
  assert.deepEqual(ambiguous.log, ["read", "verify", "create", "read"])
  const missing = attempt([row])
  assert.equal(await saveHistoryDraft({ ...missing.options, receipt: async () => { throw new Error("denied") } }), false)
  assert.deepEqual(missing.log, ["read", "verify", "create", "read"])
})
