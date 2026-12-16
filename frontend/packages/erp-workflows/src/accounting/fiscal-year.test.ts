import assert from "node:assert/strict"
import test from "node:test"
import { fiscalYearStateTag } from "@lumiere/erp-shared/accounting-create-params"
import { canPresentFiscalYearAction } from "./fiscal-year"

const actions = ["open", "edit", "close", "delete"] as const
const visible = (state: unknown) => actions.filter((action) => canPresentFiscalYearAction({ state }, action))

test("the fiscal year table and action gates agree across wire representations", () => {
  for (const state of ["Draft", { tag: "Draft" }, { Draft: [] }, "draft"]) {
    assert.equal(fiscalYearStateTag({ state }), "Draft")
    assert.deepEqual(visible(state), ["open", "edit", "delete"])
  }
  assert.deepEqual(visible({ Running: {} }), ["edit", "close"])
  assert.equal(fiscalYearStateTag({ state: { tag: "Locked" } }), "Locked")
  assert.equal(fiscalYearStateTag({ state: { Closed: [] } }), "Closed")
})

test("terminal, translated and malformed states never enable a fiscal action", () => {
  for (const state of ["Closed", "Locked", "Byafunzwe", "Brouillon", "new", null, { tag: "Draft", Locked: [] }]) {
    assert.deepEqual(visible(state), [])
  }
  assert.equal(fiscalYearStateTag({ state: "Imefungwa" }), "")
})
