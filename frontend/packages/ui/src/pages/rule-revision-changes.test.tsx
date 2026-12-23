import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { RuleRevisionChanges } from "../../../../web/app/(modules)/formalities/rule-revision-changes"
import { guided, type Revision } from "../../../../web/app/(modules)/formalities/proposal"

afterEach(cleanup)

const { configuration, bindings } = guided({
  key: "filing", cadence: "month", start: "2026-03-01", step: 1, offset: 10, at: "12:00", zone: "Africa/Kigali",
  registration: "yes", holidays: "", eventDate: "", owner: "a", reviewer: "c", backup: "", documentId: 7, versionId: 8,
})
const date = { key: "march", start: "2026-03-01", end: "2026-03-31", dueMicros: 1775822400000000, trace: [], hash: "one" }
const plan = { effective: configuration.rules[0], dates: [date], blockers: [], removed: [], changedOwner: false, provenance: {} }
const prior: Revision = { pack: "company", revision: 1, stage: "active", hash: "a", reviewer: "c", proposer: "d", configuration, bindings, plans: [plan] }
const next = { ...plan, dates: [{ ...date, dueMicros: date.dueMicros + 86400000000 }], effective: { ...plan.effective, proof: ["receipt"] } }
const head: Revision = { ...prior, revision: 2, stage: "draft", plans: [next], bindings: { ...bindings, roles: { ...bindings.roles, preparer: "b" } } }
const people = [{ value: "a", label: "Alex" }, { value: "b", label: "Sam" }]

it("shows authorized role, proof and deadline changes for a matching rule and period", () => {
  const props = { head, plan: next, rows: [prior, head] }
  const view = render(<RuleRevisionChanges {...props} people={people} />)
  const diff = screen.getByTestId("history-field-diff")
  expect(diff.querySelectorAll("dt")).toHaveLength(3)
  expect(diff.textContent).toContain("Alex")
  expect(diff.textContent).toContain("Sam")
  expect(diff.textContent).toContain("receipt")
  expect(diff.textContent).toContain("2026-03-31")
  view.rerender(<RuleRevisionChanges {...props} people={[]} />)
  expect(diff.textContent).not.toContain("Alex")
  expect(diff.textContent).not.toContain("Sam")
})

it("omits missing and ambiguous revisions, unrelated packs, rules and periods", () => {
  for (const rows of [[head], [prior, prior, head], [{ ...prior, pack: "foreign" }, head], [{ ...prior, revision: 0 }, head],
    [{ ...prior, plans: [] }, head], [{ ...prior, plans: [{ ...next, dates: [{ ...date, key: "other" }] }] }, head]]) {
    const view = render(<RuleRevisionChanges head={head} plan={next} rows={rows} people={[]} />)
    expect(screen.queryByTestId("rule-revision-changes")).toBeNull()
    view.unmount()
  }
})
