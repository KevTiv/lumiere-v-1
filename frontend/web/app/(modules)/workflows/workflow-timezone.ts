// The server's scheduler is authoritative. Use the browser's IANA data only
// to preview the next local wall-clock times, independently of the user's zone.
export const workflowZones = ["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [
  "Africa/Johannesburg", "America/Chicago", "America/Los_Angeles", "America/New_York",
  "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney",
  "Europe/London", "Europe/Paris", "Pacific/Auckland",
])]

const dayMs = 86_400_000

// Represent local date and time as a UTC calendar label, solely for arithmetic.
// Format only minute-aligned dates so offsets are exact even at midnight.
export function workflowClock(timeZone: string) {
  if (timeZone === "UTC") return (time: number) => time
  if (!/^[A-Za-z]+(?:\/[A-Za-z0-9._+-]+)+$/.test(timeZone)) return null
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit",
    })
  } catch {
    return null
  }
  return (time: number) => {
    const fields = Object.fromEntries(format.formatToParts(time).map(part => [part.type, Number(part.value)]))
    return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute)
  }
}

// Sample the offsets surrounding a matching local date, including zones with
// fractional-hour changes. Round-trip a candidate to reject nonexistent times.
// Trying the larger offset first chooses only the first instant of a fold.
export function localDayResolver(day: number, clock: (time: number) => number) {
  const offsets = [day - dayMs, day + 2 * dayMs].map(time => clock(time) - time)
  const unique = [...new Set(offsets)].sort((a, b) => b - a)
  return (label: number) => {
    for (const offset of unique) {
      const instant = label - offset
      if (clock(instant) === label) return instant
    }
    return null
  }
}
