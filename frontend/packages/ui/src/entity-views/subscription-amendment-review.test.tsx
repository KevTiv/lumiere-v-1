import { SubscriptionAmendmentReview } from "@/app/(modules)/subscriptions/subscription-amendment-review"
import { i18n } from "@lumiere/i18n"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"
import { subscriptionAmendmentsTableConfig } from "../lib/subscriptions-entity-configs"

const scope = { organizationId: 7n, companyId: 3n }
const subscription = { ...scope, id: "9007199254740993", state: "active", recurringNextDate: "2027-07-01" }
const owner = { ...scope, subscriptionId: subscription.id }
const line = { ...owner, id: "9007199254740995", productUomQty: 999, discount: 17 }
const props = { scope, subscription, lines: [line] }
const amendment = {
  ...owner, id: 8n, version: 3, effectiveDate: "2026-09-10", amendmentType: "quantity", lineId: { some: line.id },
  beforeJson: JSON.stringify({ product_uom_qty: 8.5, discount: 0, price_unit: 9517, state: "active" }),
  afterJson: JSON.stringify({ product_uom_qty: 12, discount: 7.5, price_unit: 8617, state: "paused", raw: "secret" }),
}
const renewal = {
  ...owner, id: 7n, version: 2, effective_date: "2026-09-01", amendment_type: "renew",
  before_json: JSON.stringify({ recurring_next_date: Date.UTC(2026, 8, 1) / 1000 }),
  after_json: JSON.stringify({ recurring_next_date: Date.UTC(2026, 9, 1) / 1000, intervals: 1 }),
}
afterEach(cleanup)

test("selects scoped versions in descending order and shows only paired values from that event", () => {
  const { container, rerender } = render(<SubscriptionAmendmentReview {...props} amendments={[renewal, amendment]} />)
  const trigger = screen.getByRole("combobox", { name: "Amendments" })
  expect(trigger.textContent).toContain("Sep 10, 2026 · Version 3")
  expect(trigger.textContent).toContain(line.id)
  const diff = () => screen.getByTestId("history-field-diff")
  expect(diff().querySelectorAll("dt")).toHaveLength(2)
  expect(diff().textContent).toContain("QuantityBefore8.5After12")
  expect(diff().textContent).toContain("DiscountBefore0%After7.5%")
  expect(container.textContent).not.toMatch(/secret|9517|8617|999|17%|paused/)
  chooseSelectValue(trigger, "7")
  expect(diff().textContent).toBe("Next billingBeforeSep 1, 2026AfterOct 1, 2026")
  rerender(<SubscriptionAmendmentReview {...props} subscription={{ ...subscription, recurringNextDate: undefined }} amendments={[renewal]} />)
  expect(container.textContent).toBe("")
})

test("keeps a visible line field when another is masked or unchanged, hiding the panel on loss of access", () => {
  const { container, rerender } = render(
    <SubscriptionAmendmentReview {...props} lines={[{ ...line, discount: undefined }]} amendments={[amendment]} />,
  )
  expect(container.textContent).toContain("Quantity")
  expect(container.textContent).not.toContain("Discount")
  for (const lines of [[], [line, line], [{ ...line, companyId: 4n }], [{ ...line, subscriptionId: "9" }]]) {
    rerender(<SubscriptionAmendmentReview {...props} lines={lines} amendments={[amendment]} />)
    expect(container.textContent).toBe("")
  }
  rerender(<SubscriptionAmendmentReview {...props} amendments={[{ ...amendment, afterJson: amendment.beforeJson }]} />)
  expect(container.textContent).toBe("")
})

test.each([
  ["pause", "active", "paused"],
  ["resume", "paused", "active"],
  ["cancel", "paused", "closed"],
])("shows the recorded %s transition without adding an undocumented billing change", (type, from, to) => {
  const row = {
    ...owner, id: 15n, version: 2, amendmentType: type, effectiveDate: "2026-09-01",
    beforeJson: JSON.stringify({ state: from, recurring_next_date: 1735689600 }),
    afterJson: JSON.stringify({ state: to, recurring_next_date: 1767225600 }),
  }
  const { container, rerender } = render(<SubscriptionAmendmentReview {...props} amendments={[row]} />)
  expect(screen.getByTestId("history-field-diff").textContent?.toLowerCase()).toBe(`statusbefore${from}after${to}`)
  rerender(<SubscriptionAmendmentReview {...props} amendments={[{ ...row, afterJson: row.beforeJson }]} />)
  expect(container.textContent).toBe("")
  rerender(<SubscriptionAmendmentReview {...props} subscription={{ ...subscription, state: undefined }} amendments={[row]} />)
  expect(container.textContent).toBe("")
})

test("fails closed for malformed records, masked snapshots, unsafe IDs and ambiguous versions", () => {
  const { container, rerender } = render(<SubscriptionAmendmentReview {...props} amendments={[]} />)
  for (const patch of [
    { organizationId: 8n }, { companyId: 4n }, { subscriptionId: "9007199254740992" },
    { id: 0 }, { lineId: Number(line.id) }, { version: 0 }, { version: 1.5 }, { version: 2 ** 32 },
    { amendmentType: "future" }, { effectiveDate: "unknown" }, { beforeJson: undefined },
    { afterJson: "[]" }, { beforeJson: "{" }, { afterJson: '{"discount":false,"product_uom_qty":"12"}' },
  ]) {
    rerender(<SubscriptionAmendmentReview {...props} amendments={[{ ...amendment, ...patch }]} />)
    expect(container.textContent).toBe("")
  }
  for (const patch of [{ id: amendment.id }, { version: amendment.version }]) {
    rerender(<SubscriptionAmendmentReview {...props} amendments={[amendment, { ...renewal, ...patch }]} />)
    expect(container.textContent).toBe("")
  }
  for (const next of [0, -1, 1.2, 1767225600, 1767225600000, "2026-11-01"]) {
    const row = { ...renewal, after_json: JSON.stringify({ recurring_next_date: next }) }
    rerender(<SubscriptionAmendmentReview {...props} amendments={[row]} />)
    expect(container.textContent).toBe("")
  }
})

test("the amendments list exposes the effective date without exposing the serialized snapshots", () => {
  const { view } = subscriptionAmendmentsTableConfig(i18n.getFixedT("en"))
  if (view.mode !== "table") throw new Error("Expected amendments table")
  expect(view.columns).toContainEqual(expect.objectContaining({ key: "effectiveDate", type: "date", label: "Effective" }))
  expect(view.columns.some(({ key }) => /json/i.test(key))).toBe(false)
})
