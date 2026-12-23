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
const count = z.number().int().positive().max(16000)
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
          .object({
            currency,
            amount: decimal,
            lines: count,
            journals: count,
            from: date,
            through: date,
          })
          .strict(),
      )
      .max(16000),
    details: z.array(detail).max(16000),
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
    if (data.asOf || data.totals.length || data.details.length)
      throw new Error("Unexpected coverage")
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

const measure = z.enum(["period_sale", "customer_summary"])
const countValue = z.number().int().safe().nonnegative()
const observations = z.object({
  version: z.literal(1),
  organizationId: id,
  companyId: id,
  status: z.enum(["empty", "incomplete", "verified"]),
  partial: countValue,
  overlaps: countValue,
  counts: countValue,
  totals: z.array(z.object({ adapter: measure, amount: decimal, currency, lines: count })),
  details: z
    .array(
      z.object({
        id,
        adapter: z.enum(["period_sale", "customer_summary", "physical_count"]),
        start: date,
        endExclusive: date,
        product: z.string(),
        shop: z.string().nullable(),
        customer: z.string().nullable(),
        location: z.string().nullable(),
        quantity: decimal.nullable(),
        unit: z.string().nullable(),
        amount: decimal.nullable(),
        currency: currency.nullable(),
        unitPrice: decimal.nullable(),
        pieces: decimal.nullable(),
        kilograms: decimal.nullable(),
        batchId: id,
        itemId: id,
        revision: countValue,
        recordId: id.nullable(),
        coverage: z.enum(["separate", "overlap", "superseded"]),
      }),
    )
    .max(2000),
})

function micros(value: string) {
  const [whole, fraction = ""] = value.split(".")
  return BigInt(whole + fraction.padEnd(6, "0"))
}

// The detail view is restricted to administrators. Reconcile each measure in
// isolation and never add partial periods or customer summaries to daily sales.
export function readObservations(raw: unknown, scope: Scope, period: Period) {
  const data = observations.parse(raw)
  if (
    scope.taskId ||
    data.companyId !== String(scope.companyId) ||
    data.organizationId !== String(scope.organizationId)
  )
    throw new Error("Observation scope mismatch")
  if (data.status !== "verified") {
    if (data.totals.length || data.details.length || data.counts || data.overlaps || data.partial)
      throw new Error("Unexpected observation totals")
    return data
  }
  const ids = new Set<string>()
  const totals = new Map<string, { sum: bigint; lines: number }>()
  let counts = 0,
    overlaps = 0
  for (const row of data.details) {
    const last = new Date(row.endExclusive + "T00:00:00Z")
    last.setUTCDate(last.getUTCDate() - 1)
    if (
      ids.has(row.id) ||
      row.start >= row.endExclusive ||
      (period.from && row.start < period.from) ||
      (period.through && last.toISOString().slice(0, 10) > period.through)
    )
      throw new Error("Invalid observation interval")
    ids.add(row.id)
    if (row.coverage !== "separate") {
      if (row.adapter !== "period_sale") throw new Error("Invalid observation coverage")
      if (row.coverage === "overlap") overlaps++
    } else if (row.adapter === "physical_count") {
      if (row.amount !== null || row.currency !== null)
        throw new Error("Unexpected inventory amount")
      counts++
    } else {
      if (!row.currency || !row.amount) throw new Error("Missing observation amount")
      const key = row.adapter + row.currency
      const total = totals.get(key) ?? { sum: BigInt(0), lines: 0 }
      total.sum += micros(row.amount)
      total.lines++
      totals.set(key, total)
    }
  }
  for (const total of data.totals) {
    const key = total.adapter + total.currency
    const actual = totals.get(key)
    if (!actual || actual.sum !== micros(total.amount) || actual.lines !== total.lines)
      throw new Error("Inconsistent historical total")
    totals.delete(key)
  }
  if (
    totals.size ||
    counts !== data.counts ||
    overlaps !== data.overlaps ||
    (!ids.size && !data.partial)
  )
    throw new Error("Incomplete historical evidence")
  return data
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
