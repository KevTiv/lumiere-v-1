import { expect, it } from "vitest"
import { computePaymentTermDueDate } from "./payment-term-due-date"

it("returns invoice date when payment term has no lines (immediate)", () => {
  expect(computePaymentTermDueDate("2026-04-10", [])).toBe("2026-04-10")
  expect(computePaymentTermDueDate("2026-04-10", undefined)).toBe("2026-04-10")
})

it("computes Net 30 days accurately", () => {
  expect(
    computePaymentTermDueDate("2026-01-15", [{ days: 30, months: 0, daysAfterEndOfMonth: false }]),
  ).toBe("2026-02-14")
})

it("clamps months on short months and leap years", () => {
  expect(
    computePaymentTermDueDate("2026-01-31", [{ days: 0, months: 1, daysAfterEndOfMonth: false }]),
  ).toBe("2026-02-28")
  expect(
    computePaymentTermDueDate("2024-01-31", [{ days: 0, months: 1, daysAfterEndOfMonth: false }]),
  ).toBe("2024-02-29")
})

it("computes end-of-month plus days across month and year boundaries", () => {
  expect(
    computePaymentTermDueDate("2026-01-15", [{ days: 30, months: 0, daysAfterEndOfMonth: true }]),
  ).toBe("2026-03-02")
  expect(
    computePaymentTermDueDate("2026-12-10", [{ days: 15, months: 0, daysAfterEndOfMonth: true }]),
  ).toBe("2027-01-15")
})

it("uses the latest installment date for multi-line payment terms", () => {
  expect(
    computePaymentTermDueDate("2026-03-01", [
      { days: 0, months: 0, daysAfterEndOfMonth: false, sequence: 1 },
      { days: 30, months: 0, daysAfterEndOfMonth: false, sequence: 2 },
    ]),
  ).toBe("2026-03-31")
})

it("returns empty string for invalid dates", () => {
  expect(computePaymentTermDueDate("", [])).toBe("")
  expect(computePaymentTermDueDate("2026-02-30", [])).toBe("")
})
