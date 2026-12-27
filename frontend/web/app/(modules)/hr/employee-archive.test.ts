import assert from "node:assert/strict"
import test from "node:test"
import { createInstance } from "i18next"

import {
  buildArchiveEmployeeExecutionPlan,
  buildArchiveEmployeeForm,
  canArchiveEmployeeRow,
  employeeDisplayName,
  isEmployeeActiveRow,
} from "./employee-archive"

const i18n = createInstance()
void i18n.init({ lng: "en", initAsync: false, resources: {} })
const t = i18n.t.bind(i18n)

test("only active, non-deleted employees with valid IDs can be archived", () => {
  assert.equal(canArchiveEmployeeRow({ id: 7, name: "Ada Lovelace", isActive: true }), true)
  assert.equal(
    canArchiveEmployeeRow({ id: 7, name: "Ada Lovelace", is_active: true, deleted_at: { none: [] } }),
    true,
  )
  assert.equal(canArchiveEmployeeRow({ id: 7, name: "Ada Lovelace", isActive: false }), false)
  assert.equal(
    canArchiveEmployeeRow({ id: 7, name: "Ada Lovelace", isActive: true, deletedAt: "2026-12-01" }),
    false,
  )
  assert.equal(
    canArchiveEmployeeRow({
      id: 7,
      name: "Ada Lovelace",
      isActive: true,
      deletedAt: { some: 123n },
    }),
    false,
  )
  assert.equal(canArchiveEmployeeRow({ id: 0, isActive: true }), false)
  assert.equal(isEmployeeActiveRow({ isActive: false }), false)
  assert.equal(employeeDisplayName({ id: 7, name: "Ada Lovelace" }), "Ada Lovelace")
  assert.equal(employeeDisplayName({ id: 7, workEmail: "ada@example.test" }), "ada@example.test")
  assert.equal(employeeDisplayName({ id: 7 }), "Employee #7")
})

test("archive confirmation form explicitly names the employee being archived", () => {
  const form = buildArchiveEmployeeForm([{ id: 7, name: "Ada Lovelace", isActive: true }], t)
  assert.equal(form.id, "archive-employee")
  assert.match(form.title, /Ada Lovelace/)
  assert.match(form.description ?? "", /Ada Lovelace/)
  assert.match(form.submitLabel ?? "", /Ada Lovelace/)
  const fieldNames = form.sections.flatMap((section) => section.fields.map((field) => field.name))
  assert.deepEqual(fieldNames, [
    "assetsReturned",
    "accessRevoked",
    "docsCollected",
    "overrideReason",
    "terminationDate",
  ])
})

test("archive execution plan validates incomplete offboarding override before running mutations", () => {
  const active = [{ id: 7, name: "Ada Lovelace", isActive: true }]

  const complete = buildArchiveEmployeeExecutionPlan(active, {
    assetsReturned: true,
    accessRevoked: true,
    docsCollected: true,
    terminationDate: "2026-12-31",
  })
  assert.equal(complete.length, 1)
  assert.equal(complete[0]?.employeeId, 7)
  assert.equal(complete[0]?.employeeName, "Ada Lovelace")
  assert.deepEqual(complete[0]?.completedItems, [
    "assets_returned",
    "access_revoked",
    "docs_collected",
  ])
  assert.equal(complete[0]?.overrideIncompleteChecklist, false)
  assert.equal(complete[0]?.overrideReason, undefined)
  assert.equal(complete[0]?.terminationDate?.toISOString().slice(0, 10), "2026-12-31")

  assert.throws(
    () =>
      buildArchiveEmployeeExecutionPlan(active, {
        assetsReturned: false,
        accessRevoked: true,
        docsCollected: true,
        overrideReason: "   ",
      }),
    /override reason/i,
  )

  const overridden = buildArchiveEmployeeExecutionPlan(active, {
    assetsReturned: false,
    accessRevoked: true,
    docsCollected: false,
    overrideReason: "Laptop shipped by courier",
  })
  assert.deepEqual(overridden[0]?.completedItems, ["access_revoked"])
  assert.equal(overridden[0]?.overrideIncompleteChecklist, true)
  assert.equal(overridden[0]?.overrideReason, "Laptop shipped by courier")

  assert.throws(
    () =>
      buildArchiveEmployeeExecutionPlan(active, {
        assetsReturned: true,
        accessRevoked: true,
        docsCollected: true,
        terminationDate: "not-a-date",
      }),
    /termination date/i,
  )

  assert.throws(
    () =>
      buildArchiveEmployeeExecutionPlan([{ id: 7, name: "Ada Lovelace", isActive: false }], {
        assetsReturned: true,
        accessRevoked: true,
        docsCollected: true,
      }),
    /active employees/i,
  )
})
