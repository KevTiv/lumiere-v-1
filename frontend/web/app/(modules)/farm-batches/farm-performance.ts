import { farmDate, type FarmEvent } from "./farm-batch-model"

export const farmPerformanceKinds = ["weighIn", "mortality", "feedUsage", "processing"] as const
export type FarmPerformanceKind = (typeof farmPerformanceKinds)[number]

export type FarmPerformancePoint = {
  event: FarmEvent
  day: number
  value: number
}

export const businessDayMs = 86_400_000

export function farmPerformanceSeries(events: readonly FarmEvent[], asOf: string) {
  const series: Record<FarmPerformanceKind, FarmPerformancePoint[]> = {
    weighIn: [],
    mortality: [],
    feedUsage: [],
    processing: [],
  }
  for (const event of events) {
    if (!farmDate(event.businessDate) || event.businessDate > asOf) continue
    let value: number
    switch (event.kind) {
      case "weighIn":
        if (event.sampleCount <= 0) continue
        value = event.totalWeightKg / event.sampleCount
        break
      case "feedUsage":
        value = event.quantityKg
        break
      case "mortality":
      case "processing":
        value = event.count
        break
      default:
        continue
    }

    if (!Number.isFinite(value) || value < 0) continue
    series[event.kind].push({ event, day: Date.parse(event.businessDate) / businessDayMs, value })
  }
  return series
}
