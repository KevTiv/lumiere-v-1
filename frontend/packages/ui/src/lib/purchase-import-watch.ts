import { paymentMoneyMinor } from "@lumiere/erp-shared/payment-allocation-projection"

const hour = 3_600_000
const validTime = (time: number) => Number.isSafeInteger(time) && time > 0 && time <= 8_640_000_000_000_000
const label = (value: unknown) => typeof value === "string" && value.length <= 120 && value.trim().length > 0
const duration = (hours: number) => Number.isFinite(hours) && hours >= 0 && hours <= 8760
const decimal = (value: unknown, digits: number) =>
  typeof value === "string" && value.length <= 32 ? paymentMoneyMinor(value, digits) : null

export interface ImportScope {
  organizationId: bigint
  companyId: bigint
  orderId: bigint
}

type Source = ImportScope & { source: string }
type Rule = Source & { maxAgeHours: number }
type Observation = Source & { eventId: string; publishedAt: number; observedAt: number }

export type CurrencyRule = Rule & {
  kind: "fx"
  base: string
  quote: string
  baseline: string
  commitment: string
  thresholdPercent: string
  direction: "up" | "down" | "either"
  quoteDigits: number
  cooldownHours: number
}
export type CurrencyQuote = Observation & { kind: "fx"; base: string; quote: string; rate: string }

type Cargo = { shipment: string; lineId: bigint }
export type ArrivalRule = Rule &
  Cargo & {
    kind: "shipment"
    openQuantity: number
    promisedAt: number
    customsHours: number
    inlandHours: number
    thresholdHours: number
    /** Optional scenario assumption. Excludes this shipment from existing cover. */
    coveredUntil?: number
  }
export type ShipmentEvent = Observation &
  Cargo & {
    kind: "shipment"
    sourceType: "manual" | "carrier" | "forwarder" | "vessel"
    milestone: "port_eta" | "port_arrival"
    portTime: number
    quantity: number
    vessel?: string
  }

type Watch = CurrencyRule | ArrivalRule
export type ImportObservation = CurrencyQuote | ShipmentEvent
export type Incident = "crossed" | "ongoing" | "resolved" | "clear" | "cooldown"

export interface ImportCursor {
  key: string
  publishedAt: number
  eventId: string
  active: boolean
  lastAlertAt?: number
  shortage: boolean
  originalPortTime?: number
  actualArrival?: boolean
}

export type ImportResult =
  | { kind: "ignored"; reason: "scope" | "invalid" | "stale" | "duplicate" | "older" | "pair" | "vesselOnly" }
  | {
      kind: "fx"
      event: CurrencyQuote
      cursor: ImportCursor
      incident: Incident
      changeBps: bigint
      impactMinor: bigint
    }
  | {
      kind: "shipment"
      event: ShipmentEvent
      cursor: ImportCursor
      incident: Incident
      readyAt: number
      delayHours: number
      shortage?: Incident
    }

/** Scope the cursor to the exact rule, independently of vessel changes and delivery retries. */
export function importWatchKey(rule: Watch): string {
  const identity = [
    rule.kind,
    String(rule.organizationId),
    String(rule.companyId),
    String(rule.orderId),
    rule.source,
    rule.maxAgeHours,
  ]
  const condition =
    rule.kind === "fx"
      ? [
          rule.base,
          rule.quote,
          String(decimal(rule.baseline, 6)),
          rule.direction,
          String(decimal(rule.thresholdPercent, 2)),
          rule.cooldownHours,
          String(decimal(rule.commitment, 6)),
          rule.quoteDigits,
        ]
      : [
          rule.shipment,
          String(rule.lineId),
          rule.promisedAt,
          rule.customsHours,
          rule.inlandHours,
          rule.thresholdHours,
          rule.coveredUntil,
        ]
  return JSON.stringify([...identity, ...condition])
}

function transition(active: boolean, previous = false): Incident {
  if (active) return previous ? "ongoing" : "crossed"
  return previous ? "resolved" : "clear"
}

function rounded(value: bigint, divisor: bigint) {
  return value < 0n ? -((-value + divisor / 2n) / divisor) : (value + divisor / 2n) / divisor
}

/** All timestamps are epoch milliseconds. Ignored updates never advance a cursor or rearm a watch. */
export function checkImport(
  rule: Watch,
  event: ImportObservation,
  now: number,
  previous?: ImportCursor,
): ImportResult {
  const key = importWatchKey(rule)
  if (
    rule.organizationId <= 0n ||
    rule.companyId <= 0n ||
    rule.orderId <= 0n ||
    event.organizationId !== rule.organizationId ||
    event.companyId !== rule.companyId ||
    event.orderId !== rule.orderId ||
    event.source !== rule.source ||
    event.kind !== rule.kind ||
    (previous && previous.key !== key)
  )
    return { kind: "ignored", reason: "scope" }
  if (
    !label(event.source) ||
    !label(event.eventId) ||
    !duration(rule.maxAgeHours) ||
    rule.maxAgeHours === 0 ||
    !validTime(now) ||
    !validTime(event.observedAt) ||
    !validTime(event.publishedAt) ||
    event.publishedAt > event.observedAt ||
    event.observedAt > now
  )
    return { kind: "ignored", reason: "invalid" }
  if (now - event.publishedAt > rule.maxAgeHours * hour) return { kind: "ignored", reason: "stale" }
  if (previous && (event.eventId === previous.eventId || event.publishedAt === previous.publishedAt))
    return { kind: "ignored", reason: "duplicate" }
  if (previous && event.publishedAt < previous.publishedAt) return { kind: "ignored", reason: "older" }
  const cursor = { key, eventId: event.eventId, publishedAt: event.publishedAt }
  if (rule.kind === "fx" && event.kind === "fx") {
    if (
      !/^[A-Z]{3}$/.test(rule.base) ||
      !/^[A-Z]{3}$/.test(rule.quote) ||
      rule.base === rule.quote ||
      rule.base !== event.base ||
      rule.quote !== event.quote
    )
      return { kind: "ignored", reason: "pair" }
    const base = decimal(rule.baseline, 6)
    const rate = decimal(event.rate, 6)
    const amount = decimal(rule.commitment, 6)
    const threshold = decimal(rule.thresholdPercent, 2)
    if (
      !base ||
      base < 0n ||
      !rate ||
      rate < 0n ||
      !amount ||
      amount < 0n ||
      !threshold ||
      threshold < 0n ||
      !duration(rule.cooldownHours) ||
      !Number.isInteger(rule.quoteDigits) ||
      rule.quoteDigits < 0 ||
      rule.quoteDigits > 6 ||
      !["up", "down", "either"].includes(rule.direction)
    )
      return { kind: "ignored", reason: "invalid" }
    // Compare before rounding for display. One base unit buys 'rate' units of the quote currency.
    const delta = rate - base
    const crossed =
      (rule.direction !== "down" && delta * 10_000n >= base * threshold) ||
      (rule.direction !== "up" && -delta * 10_000n >= base * threshold)
    const cooling =
      crossed &&
      !previous?.active &&
      previous?.lastAlertAt != null &&
      now - previous.lastAlertAt < rule.cooldownHours * hour
    const incident = cooling ? "cooldown" : transition(crossed, previous?.active)
    return {
      kind: "fx",
      event,
      incident,
      changeBps: rounded(delta * 10_000n, base),
      impactMinor: rounded(delta * amount, 10n ** BigInt(12 - rule.quoteDigits)),
      cursor: {
        ...cursor,
        active: crossed && !cooling,
        shortage: false,
        lastAlertAt: incident === "crossed" ? now : previous?.lastAlertAt,
      },
    }
  }
  if (
    rule.kind !== "shipment" ||
    event.kind !== "shipment" ||
    rule.shipment !== event.shipment ||
    rule.lineId !== event.lineId ||
    rule.lineId <= 0n
  )
    return { kind: "ignored", reason: "scope" }
  if (event.sourceType === "vessel") return { kind: "ignored", reason: "vesselOnly" }
  const actual = event.milestone === "port_arrival"
  if (
    !label(event.shipment) ||
    (event.vessel != null && !label(event.vessel)) ||
    !["carrier", "forwarder", "manual"].includes(event.sourceType) ||
    (!actual && event.milestone !== "port_eta") ||
    !validTime(event.portTime) ||
    !validTime(rule.promisedAt) ||
    (actual && event.portTime > event.publishedAt) ||
    (!actual && event.portTime < event.publishedAt) ||
    !Number.isFinite(rule.openQuantity) ||
    !Number.isFinite(event.quantity) ||
    event.quantity <= 0 ||
    event.quantity > rule.openQuantity ||
    !duration(rule.customsHours) ||
    !duration(rule.inlandHours) ||
    !duration(rule.thresholdHours) ||
    rule.thresholdHours === 0 ||
    (rule.coveredUntil != null && !validTime(rule.coveredUntil))
  )
    return { kind: "ignored", reason: "invalid" }
  if (previous?.actualArrival && !actual) return { kind: "ignored", reason: "older" }
  const readyAt = event.portTime + Math.round((rule.customsHours + rule.inlandHours) * hour)
  if (!validTime(readyAt)) return { kind: "ignored", reason: "invalid" }
  const delayHours = Math.max(0, (readyAt - rule.promisedAt) / hour)
  const active = delayHours >= rule.thresholdHours
  const shortage = rule.coveredUntil != null && readyAt > rule.coveredUntil
  return {
    kind: "shipment",
    event,
    readyAt,
    delayHours,
    incident: transition(active, previous?.active),
    shortage: rule.coveredUntil == null ? undefined : transition(shortage, previous?.shortage),
    cursor: {
      ...cursor,
      active,
      shortage,
      actualArrival: actual,
      originalPortTime: previous?.originalPortTime ?? event.portTime,
    },
  }
}
