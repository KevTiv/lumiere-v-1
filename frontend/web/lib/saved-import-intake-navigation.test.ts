import assert from "node:assert/strict"
import test from "node:test"
import { SUBMITTED_ROW_ENTITIES } from "@lumiere/query-hooks/hooks/csv-import-request"
import {
  readSavedImportGoal,
  savedImportActions,
  savedImportIntakeHref,
} from "./saved-import-intake-navigation"

test("a module deep link opens the shared file intake with an admitted preparation suggestion", () => {
  assert.equal(
    savedImportIntakeHref(),
    "/settings?section=imports#start-import",
  )
  const href = new URL(
    savedImportIntakeHref("stock_location"),
    "https://example.invalid",
  )
  assert.equal(href.pathname, "/settings")
  assert.equal(href.hash, "#start-import")
  assert.equal(readSavedImportGoal(href.search), "stock_location")
  assert.equal(href.searchParams.has("importTask"), false)
})

test("unknown or competing destinations do not seed a preparation", () => {
  for (const search of [
    "",
    "?importGoal=constructor",
    "?importGoal=shop_sales",
    "?importGoal=product&importGoal=contact",
  ]) {
    assert.equal(readSavedImportGoal(search), undefined)
  }
})

test("saved import actions require a ready scope, Settings and the native create grant", () => {
  for (const entity of SUBMITTED_ROW_ENTITIES) {
    const resource = entity === "hr_payslip" ? "hr_payroll" : entity
    const action = (ready: boolean, grants: string[]) =>
      savedImportActions(
        entity,
        ready,
        (name, verb) => ({ allowed: grants.includes(`${name}:${verb}`) }),
        "Start",
        (href) => {
          destination = href
        },
      )
    let destination: string | undefined
    const permissions = ["module:settings:read", `${resource}:create`]
    assert.deepEqual(action(false, permissions), [])
    assert.deepEqual(action(true, permissions.slice(0, 1)), [])
    assert.deepEqual(action(true, permissions.slice(1)), [])
    const actions = action(true, permissions)
    assert.equal(actions.length, 1)
    actions[0].onClick()
    const url = new URL(destination!, "https://example.invalid")
    assert.equal(readSavedImportGoal(url.search), entity)
    assert.equal(url.searchParams.has("importTask"), false)
  }
})
