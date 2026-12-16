import { farmDate, farmRecordId, type FarmBatch, type FarmBatchDetail } from "./farm-batch-model"
import { businessDayMs } from "./farm-performance"

/** Age is elapsed business dates since placement. Both batches must have reached this age. */
export function farmAgeCutoff(startDate: string, age: number, asOf: string) {
  if (!farmDate(startDate) || !farmDate(asOf) || !Number.isSafeInteger(age) || age < 0) return null
  const cutoff = Date.parse(startDate) + age * businessDayMs
  return cutoff <= Date.parse(asOf) ? new Date(cutoff).toISOString().slice(0, 10) : null
}

export function farmAgeObservation(batch: FarmBatch, detail: FarmBatchDetail, cutoff: string) {
  if (
    !farmRecordId(batch.id) ||
    !farmDate(cutoff) ||
    !farmDate(batch.startDate) ||
    cutoff < batch.startDate ||
    detail.id !== batch.id ||
    detail.startDate !== batch.startDate ||
    detail.species !== batch.species ||
    detail.revision !== batch.revision ||
    detail.asOf !== cutoff ||
    detail.metrics?.asOf !== cutoff ||
    !Array.isArray(detail.events)
  )
    return null

  // The detail API includes later events even for a historical metrics snapshot.
  const events = detail.events.filter(
    ({ businessDate }) => farmDate(businessDate) && businessDate >= batch.startDate && businessDate <= cutoff,
  )
  const weights = events.filter((event) => event.kind === "weighIn" && event.businessDate === cutoff)
  const weight = weights.length === 1 ? weights[0] : undefined
  const sample =
    weight?.kind === "weighIn" &&
    farmRecordId(weight.id) &&
    Number.isSafeInteger(weight.sampleCount) &&
    weight.sampleCount > 0 &&
    Number.isFinite(weight.totalWeightKg) &&
    weight.totalWeightKg > 0
      ? { meanKg: weight.totalWeightKg / weight.sampleCount, id: weight.id, count: weight.sampleCount }
      : null
  const feed = events.filter((event) => event.kind === "feedUsage")
  const recordedKg = feed.reduce(
    (sum, event) => (event.kind === "feedUsage" && event.quantityKg >= 0 ? sum + event.quantityKg : NaN),
    0,
  )
  return {
    cutoff,
    sample,
    recordedFeedKg: feed.length > 0 && Number.isFinite(recordedKg) ? recordedKg : null,
    metrics: detail.metrics,
  }
}

export function farmMarginEstimate(quantity: string, price: string, unitCost: string) {
  const values = [quantity, price, unitCost]
  if (!values.every((value) => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value))) return null
  const kg = Number(quantity)
  const revenue = kg * Number(price)
  const costs = kg * Number(unitCost)
  if (kg <= 0 || !Number.isFinite(kg) || !Number.isSafeInteger(Math.round(Math.max(revenue, costs) * 1000)))
    return null
  return { revenue, margin: revenue - costs }
}
