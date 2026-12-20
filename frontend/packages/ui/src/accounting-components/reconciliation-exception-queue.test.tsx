import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { ReconciliationExceptionQueue } from "./reconciliation-exception-queue"
import type { BankExceptionQueueItem } from "./reconciliation-workbench-model"

const items: BankExceptionQueueItem[] = [
  {
    lineId: "101",
    statementId: "2",
    lineLabel: "Short receipt",
    category: "short",
    bankAmount: 60,
    candidateOpenTotal: 100,
    difference: -40,
    unappliedAmount: 0,
    reason: "Bank amount is below open invoice balance (partial settlement review).",
    currencyId: "7",
    currencyCode: "EUR",
    decimalPlaces: 2,
  },
  {
    lineId: "102",
    statementId: "2",
    lineLabel: "Overpayment receipt",
    category: "excess",
    bankAmount: 110,
    candidateOpenTotal: 100,
    difference: 10,
    unappliedAmount: 10,
    reason: "Bank amount exceeds open invoice balance (unapplied overpayment review).",
    currencyId: "7",
    currencyCode: "EUR",
    decimalPlaces: 2,
  },
  {
    lineId: "103",
    statementId: "2",
    lineLabel: "Unmatched wire",
    category: "unmatched",
    bankAmount: -50,
    candidateOpenTotal: 0,
    difference: -50,
    unappliedAmount: 0,
    reason: "No eligible open invoices or bills match this bank line.",
    currencyId: "7",
    currencyCode: "EUR",
    decimalPlaces: 2,
  },
  {
    lineId: "104",
    statementId: "2",
    lineLabel: "FX transfer",
    category: "conflicting",
    bankAmount: 100,
    candidateOpenTotal: 0,
    difference: 100,
    unappliedAmount: 0,
    reason: "Foreign-currency bank line requires FX review.",
    currencyId: "7",
    currencyCode: "EUR",
    decimalPlaces: 2,
  },
]

describe("ReconciliationExceptionQueue", () => {
  it("renders short, excess, unmatched, and conflicting lines with filtering and focus callback", () => {
    const onFocusLine = vi.fn()
    render(<ReconciliationExceptionQueue items={items} focusedLineId="101" onFocusLine={onFocusLine} />)

    expect(screen.getByTestId("bank-exception-queue")).toBeTruthy()
    expect(screen.getByText("Exception queue (4)")).toBeTruthy()
    expect(screen.getByTestId("bank-exception-item-101")).toBeTruthy()
    expect(screen.getByTestId("bank-exception-item-102")).toBeTruthy()
    expect(screen.getByText(/Unapplied residual:/)).toBeTruthy()

    // Filter to excess only
    fireEvent.click(screen.getByRole("button", { name: /Excess \/ Overpayment \(1\)/ }))
    expect(screen.queryByTestId("bank-exception-item-101")).toBeNull()
    expect(screen.getByTestId("bank-exception-item-102")).toBeTruthy()

    // Focus the excess line
    fireEvent.click(screen.getByRole("button", { name: "Review line" }))
    expect(onFocusLine).toHaveBeenCalledWith("102")
  })
})
