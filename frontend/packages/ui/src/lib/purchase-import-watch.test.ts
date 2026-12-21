import { describe, expect, it } from "vitest"
import {
  checkImport,
  checkShipmentPlan,
  remainingShipmentQuantity,
  type CurrencyRule,
  type CurrencyQuote,
  type ArrivalRule,
  type ShipmentEvent,
} from "./purchase-import-watch"

const hour = 3600000
const now = Date.parse("2026-03-01T10:00:00Z")
const scope = { organizationId: 7n, companyId: 2n, orderId: 50n, source: "Bank A" }
const pair = { base: "USD", quote: "RWF" }
const rule: CurrencyRule = {
  ...scope,
  ...pair,
  kind: "fx",
  baseline: "1400",
  commitment: "10000",
  thresholdPercent: "2",
  direction: "up",
  quoteDigits: 0,
  cooldownHours: 2,
  maxAgeHours: 24,
}
const quote = (rate: string, delta = 0): CurrencyQuote => ({
  ...scope,
  ...pair,
  kind: "fx",
  eventId: `quote-${delta}`,
  observedAt: now + delta * hour,
  publishedAt: now + delta * hour,
  rate,
})
const cargo = { ...scope, source: "Carrier A", shipment: "Container 1", lineId: 20n }
const arrival: ArrivalRule = {
  ...cargo,
  kind: "shipment",
  maxAgeHours: 12,
  promisedAt: now + 24 * hour,
  openQuantity: 10,
  thresholdHours: 48,
  customsHours: 10,
  inlandHours: 2,
}
const update = (delay: number, time = 0): ShipmentEvent => ({
  ...cargo,
  kind: "shipment",
  eventId: `event-${time}`,
  observedAt: now + time * hour,
  publishedAt: now + time * hour,
  portTime: arrival.promisedAt + (delay - 12) * hour,
  quantity: 3,
  vessel: "Alpha",
  milestone: "port_eta",
  sourceType: "forwarder",
})

describe("import exposure", () => {
  it("compares the exact unrounded rate and gives the indicative company-currency impact once", () => {
    const first = checkImport(rule, quote("1442"), now)
    expect(first).toMatchObject({ kind: "fx", changeBps: 300n, impactMinor: 420000n, incident: "crossed" })
    if (first.kind !== "fx") throw new Error("Missing quote")
    expect(checkImport(rule, quote("1442"), now, first.cursor)).toMatchObject({ reason: "duplicate" })
    expect(checkImport(rule, quote("1442", 1), now + hour, first.cursor)).toMatchObject({
      incident: "ongoing",
    })
    expect(checkImport(rule, quote("1427.999999"), now)).toMatchObject({ incident: "clear" })
    expect(checkImport(rule, quote("1428"), now)).toMatchObject({ incident: "crossed" })
    expect(checkImport({ ...rule, direction: "down" }, quote("1358"), now)).toMatchObject({
      incident: "crossed",
      impactMinor: -420000n,
    })
  })

  it("rearms on recovery and honors the cooldown without consuming the next crossing", () => {
    let cursor
    for (const [step, rate, incident] of [
      [0, "1442", "crossed"],
      [0.5, "1400", "resolved"],
      [1, "1442", "cooldown"],
      [2, "1442", "crossed"],
    ] as const) {
      const result = checkImport(rule, quote(rate, step), now + step * hour, cursor)
      expect(result).toMatchObject({ incident })
      if (result.kind !== "fx") throw new Error("Missing quote")
      cursor = result.cursor
    }
  })

  it("rejects rates from another tenant, source or direction and missing, stale or invalid observations", () => {
    const valid = quote("1442")
    for (const change of [{ companyId: 3n }, { organizationId: 4n }, { orderId: 5n }, { source: "Bank B" }]) {
      expect(checkImport(rule, { ...valid, ...change }, now)).toMatchObject({ reason: "scope" })
    }
    expect(checkImport(rule, { ...valid, base: "RWF", quote: "USD" }, now)).toMatchObject({ reason: "pair" })
    expect(checkImport(rule, quote("1442", -25), now)).toMatchObject({ reason: "stale" })
    expect(checkImport(rule, quote("1442", 1), now)).toMatchObject({ reason: "invalid" })
    for (const rate of ["", "NaN", "1.1234567", "0", "-1"]) {
      expect(checkImport(rule, quote(rate), now)).toMatchObject({ reason: "invalid" })
    }
  })
})

describe("shipment risk", () => {
  it("retains the first port estimate and order allocation through transshipment and deduplicates unchanged polls", () => {
    const start = checkImport(arrival, update(49), now)
    expect(start).toMatchObject({
      kind: "shipment",
      incident: "crossed",
      delayHours: 49,
      readyAt: arrival.promisedAt + 49 * hour,
    })
    if (start.kind !== "shipment") throw new Error("Missing arrival")
    let prior = start.cursor
    for (const step of [1, 2]) {
      const result = checkImport(arrival, { ...update(49, step), vessel: "Beta" }, now + step * hour, prior)
      expect(result).toMatchObject({
        incident: "ongoing",
        event: { vessel: "Beta", lineId: 20n, quantity: 3 },
      })
      if (result.kind !== "shipment") throw new Error("Missing arrival")
      prior = result.cursor
    }
    expect(checkImport(arrival, update(0), now + 3 * hour, prior)).toMatchObject({ reason: "older" })
    const cleared = checkImport(arrival, update(2, 3), now + 3 * hour, prior)
    expect(cleared).toMatchObject({ incident: "resolved", cursor: { originalPortTime: update(49).portTime } })
    if (cleared.kind !== "shipment") throw new Error("Missing arrival")
    expect(checkImport(arrival, update(55, 4), now + 4 * hour, cleared.cursor)).toMatchObject({
      incident: "crossed",
    })
  })

  it("can identify a shortage before a delay breach and refuse stale or unsupported cargo evidence", () => {
    expect(checkImport({ ...arrival, coveredUntil: arrival.promisedAt }, update(1), now)).toMatchObject({
      incident: "clear",
      shortage: "crossed",
    })
    expect(checkImport(arrival, update(2, -13), now)).toMatchObject({ reason: "stale" })
    expect(checkImport(arrival, { ...update(2), lineId: 21n }, now)).toMatchObject({ reason: "scope" })
    expect(checkImport(arrival, { ...update(2), quantity: 11 }, now)).toMatchObject({ reason: "invalid" })
    expect(checkImport(arrival, { ...update(2), sourceType: "vessel" }, now)).toMatchObject({
      reason: "vesselOnly",
    })
    const arrived = checkImport(arrival, { ...update(0), portTime: now, milestone: "port_arrival" }, now)
    expect(arrived).toMatchObject({ kind: "shipment", readyAt: now + 12 * hour })
    expect(arrived).not.toHaveProperty("received")
    if (arrived.kind !== "shipment") throw new Error("Missing arrival")
    expect(checkImport(arrival, update(49, 2), now + 2 * hour, arrived.cursor)).toMatchObject({
      reason: "older",
    })
  })
})

describe("split shipment scenarios", () => {
  it("only replaces the relevant booking and keeps unrelated open lines separate", () => {
    const first = checkShipmentPlan([], arrival, update(49), now)
    const second = { ...arrival, shipment: "Container 2" }
    const split = { ...update(0), shipment: second.shipment, quantity: 7 }
    const full = checkShipmentPlan(first.allocations, second, split, now)
    expect(remainingShipmentQuantity(10, full.allocations)).toBe(0)
    const excess = checkShipmentPlan(full.allocations, arrival, { ...update(50, 1), quantity: 4 }, now + hour)
    expect(excess.result).toEqual({ kind: "ignored", reason: "overAllocated" })
    expect(excess.allocations).toBe(full.allocations)
    const changed = checkShipmentPlan(
      full.allocations,
      arrival,
      { ...update(50, 1), quantity: 2, vessel: "Beta" },
      now + hour,
    )
    expect(changed.allocations).toHaveLength(2)
    expect(changed.allocations[0]).toMatchObject({
      event: { vessel: "Beta" },
      cursor: { originalPortTime: update(49).portTime },
    })
    expect(changed.allocations[1]).toBe(full.allocations[0])
    expect(remainingShipmentQuantity(10, changed.allocations)).toBe(1)
    for (const change of [{ lineId: 30n }, { companyId: 19n }, { organizationId: 5n }, { orderId: 17n }]) {
      const other = checkShipmentPlan(
        full.allocations,
        { ...arrival, ...change },
        { ...update(0), ...change },
        now,
      )
      expect(other.allocations).toHaveLength(3)
    }
  })

  it("keeps physical arrival through handoffs, casing and changes to alert settings", () => {
    const first = checkShipmentPlan(
      [],
      arrival,
      { ...update(0), milestone: "port_arrival", portTime: now },
      now,
    )
    const changed = { source: "Carrier B", shipment: "container 1" }
    const lateEstimate = checkShipmentPlan(
      first.allocations,
      { ...arrival, ...changed, thresholdHours: 6 },
      { ...update(2, 1), ...changed },
      now + hour,
    )
    expect(lateEstimate.result).toEqual({ kind: "ignored", reason: "older" })
    expect(lateEstimate.allocations).toBe(first.allocations)
  })

  it("uses fixed precision for fractional quantities and rejects amounts below supported precision", () => {
    const rule = { ...arrival, openQuantity: 0.3 }
    const first = checkShipmentPlan([], rule, { ...update(0), quantity: 0.1 }, now)
    const second = checkShipmentPlan(
      first.allocations,
      { ...rule, shipment: "B" },
      { ...update(0), shipment: "B", quantity: 0.2 },
      now,
    )
    expect(remainingShipmentQuantity(0.3, second.allocations)).toBe(0)
    expect(checkShipmentPlan([], rule, { ...update(0), quantity: 0.0000001 }, now).result).toEqual({
      kind: "ignored",
      reason: "invalid",
    })
  })
})
