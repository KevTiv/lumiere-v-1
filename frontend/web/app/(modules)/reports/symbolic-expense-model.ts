import { z } from "zod"
import type { ReportPreviewRequest } from "@lumiere/erp-shared/report-schemas"

export type ReviewScope = {
  organizationId: number
  companyId: number
  actor: string
}

export type ReviewPeriod = { month: string; timezone: string }

export function reviewRequest(scope: ReviewScope, { month, timezone }: ReviewPeriod) {
  if (!Number.isSafeInteger(scope.organizationId) || scope.organizationId <= 0 ||
    !Number.isSafeInteger(scope.companyId) || scope.companyId <= 0 ||
    !scope.actor || scope.actor === "unknown" ||
    !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith("0000") ||
    !timezone || timezone.trim() !== timezone) return null
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone })
  } catch {
    return null
  }
  return { companyId: scope.companyId, date: month + "-01", timezone } satisfies ReportPreviewRequest
}

const count = z.number().int().safe().nonnegative()
const text = z.string().trim().min(1)
const timestamp = z.string().datetime({ offset: true })

// Keep only displayed fields. In particular, never retain native evidence IDs
// or an actor identity in a generic query cache or client-side history.
const previewSchema = z.object({
  design: z.literal("monthly_expense_review_v1"),
  summary: text.max(65536),
  source: z.object({
    reportKey: z.literal("expense_posting_review_v1"),
    schemaVersion: z.literal(1),
    generatedBy: z.string(),
    generatedAt: timestamp,
    watermark: text,
    currency: z.object({ currencyId: count.positive(), minorUnitScale: count.max(6) }),
    scope: z.object({
      organizationId: count.positive(), companyId: count.positive(),
      localDate: text, dateFrom: text, dateToExclusive: text, timezone: text,
    }),
    sourceWatermark: z.object({
      queriedAt: timestamp, cutoffLabel: text,
      sourceRows: z.array(z.object({
        source: z.enum(["hr_expense", "expense_sheet", "account_move"]),
        rows: count,
      })).length(3),
    }),
    caveats: z.array(text).length(4),
    report: z.object({
      excludedOtherCurrencyCount: count, evidenceOmittedCount: count,
      holdCount: count, postedEvidenceCount: count,
    }),
  }),
})

export function privateReview(value: unknown, scope: ReviewScope, period: ReviewPeriod) {
  const request = reviewRequest(scope, period)
  const parsed = previewSchema.safeParse(value)
  if (!request || !parsed.success) return null
  const { summary, source } = parsed.data
  const { generatedBy, scope: observed, ...details } = source
  if (generatedBy !== scope.actor || observed.organizationId !== scope.organizationId ||
    observed.companyId !== request.companyId || observed.timezone !== request.timezone ||
    observed.localDate !== request.date || observed.dateFrom !== request.date ||
    source.generatedAt !== source.sourceWatermark.queriedAt ||
    new Set(source.sourceWatermark.sourceRows.map(row => row.source)).size !== 3) return null
  return { summary, ...details }
}

export type PrivateReview = NonNullable<ReturnType<typeof privateReview>>
