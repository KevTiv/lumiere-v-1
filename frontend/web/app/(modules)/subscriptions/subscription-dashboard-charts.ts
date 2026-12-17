
import { i18n } from "@lumiere/i18n"
/**
 * Pure data behind the Subscriptions dashboard charts: MRR with new business and churn rate per
 * month, and the plan mix of active MRR. Built from the subscription rows the module loads.
 *
 * History is reconstructed from each subscription's start and close dates with its current MRR,
 * so a past month reflects who was subscribed then, priced at today's contract value.
 */
import { formatEntityReference } from "@lumiere/ui/lib/entity-row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { createHistoryBuckets, resolveHistoryPeriod, type HistoryPeriod } from "@lumiere/erp-shared/history-period"
import { variantTag } from "@lumiere/erp-workflows"
import type { Subscription, SubscriptionPlan } from "@lumiere/stdb/types"
import { chartColor, monthBuckets, type ChartDatum, type ChartSeriesSpec } from "@lumiere/ui/lib/chart-format"
import type { ShareBarRow } from "@lumiere/ui"
import { timestampMs } from "../accounting/accounting-dashboard-charts"

/** Contract-currency MRR; converted local values cannot be labelled with the contract currency. */
export function subscriptionMrr(row: Subscription): number {
  for (const value of [row.recurringMrr, row.recurringMonthly]) {
    const n = Number(value ?? 0)
    if (Number.isFinite(n) && n > 0) return n
  }
  return 0
}

function isTrial(row: Subscription): boolean {
  return row.isTrial === true
}

function closeMs(row: Subscription): number | null {
  if (row.closeDate != null) return timestampMs(row.closeDate)
  const state = variantTag(row.state).toLowerCase()
  // Closed without a recorded date: treat as closed at its last update.
  return state === "closed" ? timestampMs(row.updatedAt) : null
}

/** Was the (paying) subscription running at `ms`? */
function activeAt(row: Subscription, ms: number): boolean {
  if (isTrial(row) || !["active", "closed"].includes(variantTag(row.state).toLowerCase())) return false
  const start = timestampMs(row.dateStart) ?? timestampMs(row.createdAt)
  if (start == null || start > ms) return false
  const closed = closeMs(row)
  return closed == null || closed > ms
}

/** Left-hand snapshot at an exclusive boundary, without rounding microsecond timestamps. */
function activeBefore(row: Subscription, ms: number): boolean {
  if (isTrial(row) || !["active", "closed"].includes(variantTag(row.state).toLowerCase())) return false
  const start = timestampMs(row.dateStart) ?? timestampMs(row.createdAt)
  const closed = closeMs(row)
  return start !== null && start < ms && (closed === null || closed >= ms)
}

/** MRR at each month end, the MRR that started in the month, and churn as a share of opening MRR. */
export function mrrAndChurnByMonth(subscriptions: readonly Subscription[], now: Date, months = 12, locale?: string): ChartDatum[] {
  // Legacy chart-kit buckets include the final millisecond; the history engine uses exclusive ends.
  return contractMrrBuckets(subscriptions, now, monthBuckets(months, now, locale).map(bucket => ({ ...bucket, endMs: bucket.endMs + 1 })))
}

/** Full dated contract coverage, not an MRR ledger or a fabricated prior period. */
export function mrrAndChurnHistory(
  subscriptions: readonly Subscription[], now: Date, period: HistoryPeriod = "all",
  locale?: string, timeZone = "UTC",
): ChartDatum[] {
  // Created/updated timestamps are not contract start/close evidence.
  // Unknown dates must not extend contracts across invented intervals.
  const dated = subscriptions.filter((row) => timestampMs(row.dateStart) !== null
    && (variantTag(row.state).toLowerCase() !== "closed" || timestampMs(row.closeDate) !== null))
  const bounds = resolveHistoryPeriod(period, { now, timeZone })
  const endMs = Math.min(bounds.endMs ?? now.getTime(), now.getTime())
  let startMs = bounds.startMs
  if (startMs === null) {
    for (const row of dated) {
      if (isTrial(row) || !["active", "closed"].includes(variantTag(row.state).toLowerCase())) continue
      const start = timestampMs(row.dateStart) ?? timestampMs(row.createdAt)
      if (start !== null && start < endMs) startMs = Math.min(startMs ?? start, start)
    }
  }
  if (startMs === null || startMs >= endMs) return []
  return contractMrrBuckets(dated, now, createHistoryBuckets({ startMs, endMs }, { locale, timeZone, maxBuckets: 36 }))
}

function contractMrrBuckets(
  subscriptions: readonly Subscription[], now: Date,
  buckets: readonly { label: string; startMs: number; endMs: number }[],
): ChartDatum[] {
  return buckets.map((bucket) => {
    const endMs = Math.min(bucket.endMs, now.getTime())
    let mrr = 0
    let opening = 0
    let added = 0
    let churned = 0
    for (const row of subscriptions) {
      const value = subscriptionMrr(row)
      if (value <= 0 || !["active", "closed"].includes(variantTag(row.state).toLowerCase())) continue
      if (activeBefore(row, endMs)) mrr += value
      if (activeBefore(row, bucket.startMs)) opening += value
      const start = timestampMs(row.dateStart) ?? timestampMs(row.createdAt)
      if (!isTrial(row) && start != null && start >= bucket.startMs && start < endMs) added += value
      const closed = closeMs(row)
      if (!isTrial(row) && start != null && closed != null && closed >= start && closed >= bucket.startMs && closed < endMs) churned += value
    }
    const row: ChartDatum = { month: bucket.label, mrr, newMrr: added }
    if (opening > 0) row.churnRate = Math.round((churned / opening) * 1000) / 10
    return row
  })
}

/** Active MRR by plan: the largest `maxPlans` plans, the rest folded into "Other plans". */
export function planMix(
  subscriptions: readonly Subscription[],
  plans: readonly SubscriptionPlan[],
  now: Date,
  maxPlans = 5,
): { segments: ChartSeriesSpec[]; rows: ShareBarRow[] } {
  const planNames = new Map(plans.map((plan) => [String(plan.id), plan.name]))
  const byPlan = new Map<string, number>()
  for (const row of subscriptions) {
    if (!activeAt(row, now.getTime())) continue
    const value = subscriptionMrr(row)
    if (value <= 0) continue
    const key = parseStrictU64(row.planId)?.toString() ?? "unavailable"
    byPlan.set(key, (byPlan.get(key) ?? 0) + value)
  }
  const ranked = [...byPlan.entries()].sort((a, b) => b[1] - a[1])
  const top = ranked.slice(0, maxPlans)
  const otherTotal = ranked.slice(maxPlans).reduce((sum, [, value]) => sum + value, 0)
  const segments: ChartSeriesSpec[] = top.map(([key], index) => ({
    key: `plan-${key}`,
    label: formatEntityReference(key, { labels: planNames, formatId: (id) => `Plan #${id}`, missing: "Plan unavailable" }),
    color: chartColor(index),
  }))
  const values: { [segmentKey: string]: number } = {}
  for (const [key, value] of top) values[`plan-${key}`] = value
  if (otherTotal > 0) {
    segments.push({ key: "other", label: i18n.t("subscriptions.subscriptionDashboardCharts.otherPlans"), color: "hsl(var(--muted-foreground))" })
    values.other = otherTotal
  }
  return { segments, rows: segments.length > 0 ? [{ label: i18n.t("subscriptions.builtIn.moduleDashboardConfigs.subscriptionsModuleConfig.mrr.label"), values }] : [] }
}
