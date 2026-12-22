import { z } from "zod"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { accountMoveBatchHref, moduleBackfillRecordHref } from "@lumiere/erp-shared/record-links"
import { sourceReviewHistoryHref } from "@lumiere/query-hooks/hooks/source-review-navigation"

export type Scope = {
  identity: string
  organizationId: number
  companyId: number
  taskId?: string
}

export type Period = { from: string; through: string }

const id = z
  .string()
  .regex(/^[1-9]\d{0,19}$/)
  .refine((value) => parseStrictU64(value) !== undefined)
const date = z.string().date()
const decimal = z.string().regex(/^\d{1,16}(?:\.\d{1,6})?$/)
const currency = z.string().regex(/^[A-Z]{3}$/)
const count = z.number().int().positive().max(2000)
const taskId = z.string().regex(/^[a-f0-9]{32}$/)

const detail = z
  .object({
    recordId: id,
    journalId: id,
    productId: id,
    batchId: id.nullable(),
    itemId: id.nullable(),
    revision: z.number().int().positive().max(2147483647).nullable(),
    day: date,
    shop: z.string().min(1),
    product: z.string().min(1),
    sku: z.string().min(1),
    quantity: decimal,
    unit: z.string().min(1),
    unitPrice: decimal,
    amount: decimal,
    currency,
  })
  .strict()

const coverage = z
  .object({
    version: z.literal(1),
    organizationId: id,
    companyId: id,
    taskId: taskId.nullable(),
    status: z.enum(["verified", "incomplete", "empty"]),
    asOf: z.string().datetime().nullable(),
    totals: z
      .array(
        z
          .object({ currency, amount: decimal, lines: count, journals: count, from: date, through: date })
          .strict(),
      )
      .max(2000),
    details: z.array(detail).max(2000),
  })
  .strict()

export type Coverage = z.infer<typeof coverage>
export type Detail = z.infer<typeof detail>

export function readCoverage(raw: unknown, scope: Scope, period: Period): Coverage {
  const data = coverage.parse(raw)
  if (
    data.organizationId !== String(scope.organizationId) ||
    data.companyId !== String(scope.companyId) ||
    data.taskId !== (scope.taskId ?? null)
  )
    throw new Error("Coverage scope mismatch")
  if (data.status !== "verified") {
    if (data.asOf || data.totals.length || data.details.length) throw new Error("Unexpected coverage")
    return data
  }
  const inRange = (day: string) =>
    (!period.from || day >= period.from) && (!period.through || day <= period.through)
  if (
    !data.asOf ||
    !data.totals.length ||
    data.totals.some(
      (total) =>
        total.from > total.through ||
        !inRange(total.from) ||
        !inRange(total.through) ||
        total.journals > total.lines,
    ) ||
    new Set(data.totals.map((total) => total.currency)).size !== data.totals.length ||
    new Set(data.details.map((line) => line.recordId)).size !== data.details.length ||
    (data.details.length > 0 &&
      data.details.length !== data.totals.reduce((count, total) => count + total.lines, 0)) ||
    data.details.some(
      (line) =>
        !inRange(line.day) ||
        (scope.taskId
          ? !line.batchId || !line.itemId || !line.revision
          : line.batchId !== null || line.itemId !== null || line.revision !== null),
    )
  )
    throw new Error("Invalid verified coverage")
  return data
}

export function coverageUrl({ companyId, taskId }: Scope, { from, through }: Period) {
  const query = new URLSearchParams({ companyId: String(companyId) })
  if (taskId !== undefined) query.set("taskId", taskId)
  if (from) query.set("from", from)
  if (through) query.set("through", through)
  return `/api/changeset-insights?${query}`
}

export function evidenceLinks(companyId: number, line: Detail) {
  return {
    record: moduleBackfillRecordHref("shop_sales", { companyId, recordId: line.recordId }),
    journal: accountMoveBatchHref([line.journalId], companyId),
    source:
      line.batchId && line.itemId && line.revision
        ? sourceReviewHistoryHref(String(companyId), {
            batchId: line.batchId,
            itemId: line.itemId,
            revision: line.revision,
          })
        : undefined,
  }
}

// Format the integer portion independently to preserve six-place source precision.
export function exactAmount(value: string, locale: string) {
  const [whole, fraction] = value.split(".")
  const format = new Intl.NumberFormat(locale)
  const integer = format.format(BigInt(whole))
  if (!fraction) return integer
  const separator = format.formatToParts(0.1).find((part) => part.type === "decimal")?.value ?? "."
  return integer + separator + fraction
}
