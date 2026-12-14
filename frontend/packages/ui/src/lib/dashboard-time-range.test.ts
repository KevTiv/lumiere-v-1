import { describe, expect, it } from "vitest"
import { dashboardActivityRanges, isTimestampInRange, previousPeriodMs, timeRangeToMs } from "./dashboard-time-range"

describe("dashboard history compatibility", () => {
  it("lets existing numeric filters cover all dates without comparing against an invented prior period", () => {
    const all = timeRangeToMs("all")
    expect(isTimestampInRange(Date.parse("1950-01-01"), all.startMs, all.endMs)).toBe(true)
    expect(isTimestampInRange(0, all.startMs, all.endMs)).toBe(true)
    expect(isTimestampInRange(NaN, all.startMs, all.endMs)).toBe(false)
    expect(previousPeriodMs("all")).toBeUndefined()
    expect(previousPeriodMs("all", undefined, { coverage: { startMs: 0, endMs: 100 } })).toBeUndefined()
  })

  it("keeps custom through dates inclusive and exact next-day boundaries exclusive", () => {
    const range = timeRangeToMs({ kind: "custom", from: "1960-01-01", through: "2025-12-31" })
    expect(new Date(range.startMs).toISOString()).toBe("1960-01-01T00:00:00.000Z")
    expect(new Date(range.endMs).toISOString()).toBe("2026-01-01T00:00:00.000Z")
    expect(isTimestampInRange(range.endMs, range.startMs, range.endMs)).toBe(false)
  })
})

describe("dashboard activity comparisons", () => {
  it("uses the last edit before creation and keeps the previous and current periods disjoint", () => {
    const now = new Date("2026-10-31T23:59:59.999Z")
    const { startMs, endMs, previousRange, inCurrentRange, inPreviousRange } = dashboardActivityRanges("today", now)
    expect(previousRange?.endMs).toBe(startMs)
    expect(inPreviousRange({ createDate: startMs - 1 })).toBe(true)
    expect(inPreviousRange({ createDate: startMs })).toBe(false)
    expect(inCurrentRange({ write_date: startMs, createDate: startMs - 1 })).toBe(true)
    expect(inCurrentRange({ writeDate: startMs - 1, write_date: startMs, createDate: startMs })).toBe(false)
    expect(inCurrentRange({ create_date: BigInt(startMs) * 1000n })).toBe(true)
    expect(inCurrentRange({ create_date: String(endMs * 1000 - 1) })).toBe(true)
    expect(inCurrentRange({ writeDate: endMs })).toBe(false)
    expect(inCurrentRange({ writeDate: "bad", createDate: startMs })).toBe(false)
  })

  it("keeps all-time counts inclusive without inventing a previous comparison", () => {
    const ranges = dashboardActivityRanges("all")
    expect(ranges.inCurrentRange({})).toBe(true)
    expect(ranges.inPreviousRange({ writeDate: 1 })).toBe(false)
    expect(ranges.previousRange).toBeUndefined()
  })
})
