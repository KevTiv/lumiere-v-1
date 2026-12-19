import type { ReportPreview } from "@lumiere/erp-shared/report-schemas"

export const syntheticActor = "ab".repeat(32)

export function symbolicExpenseFixture() {
  const total = { minorUnits: -5, scale: 2 }
  const generatedAt = "2026-04-04T09:00:00.000Z"
  const window = {
    cutoffLabel: "2026-03 Europe/Paris local month",
    windowStartUtc: "2026-02-28T23:00:00Z",
    windowEndUtc: "2026-03-31T22:00:00Z",
  }
  const source: Extract<ReportPreview, { reportKey: "expense_posting_review_v1" }> = {
    reportKey: "expense_posting_review_v1", schemaVersion: 1,
    generatedBy: syntheticActor, generatedAt,
    scope: {
      organizationId: 1, companyId: 1, localDate: "2026-03-01", dateFrom: "2026-03-01",
      dateToExclusive: "2026-04-01", timezone: "Europe/Paris", ...window,
    },
    currency: { currencyId: 4, minorUnitScale: 2 },
    sourceWatermark: {
      ...window, accountingCutoff: window.windowEndUtc, queriedAt: generatedAt, sourceRows: [
        { source: "hr_expense", rows: 2 }, { source: "expense_sheet", rows: 1 }, { source: "account_move", rows: 0 },
      ],
    },
    watermark: "EXPENSE POSTING REVIEW",
    caveats: ["Line dates determine the month.", "Other currencies are excluded.", "Posting does not prove reimbursement.", "Evidence is capped."],
    report: {
      expenseCount: 1, total, states: [{ state: "posted", count: 1, total }],
      holdCount: 1, postedEvidenceCount: 0, missingPostingCount: 1, missingReceiptCount: 1,
      excludedOtherCurrencyCount: 1, evidenceOmittedCount: 0,
      evidence: [{ expenseId: "9007199254740993", sheetId: "42", state: "posted", missingReceipt: true, onHold: true }],
    },
  }
  return {
    design: "monthly_expense_review_v1",
    summary: "1 expense lacks posting evidence. 1 expense line totals -0.05. 1 line lacks a receipt.",
    source,
  }
}

export const syntheticConsentNowUnix = 1_775_000_000 // 2026-03-31T23:33:20Z

export const defaultPermittedConsentActions = [
  "Propose unbound expense layout only",
]

export const defaultDeniedConsentActions = [
  "No ERP values",
  "No report execution",
  "No PDF bytes",
  "No internal identifiers",
]
