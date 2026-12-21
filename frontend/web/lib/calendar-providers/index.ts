import { caldav } from "./caldav"
import { cloudCalendar } from "./cloud"
import { CalendarProviderError, clipBusy, marker, rangeUtc, requireProvider } from "./shared"
import type { CalendarCredentials, CalendarAdapter } from "./shared"

export { CalendarProviderError }
export type { CalendarProvider, CalendarCredentials, CalendarAdapter, BusyRange, ManagedBlock } from "./shared"

// Keep HTTP responses, authentication failures and provider exceptions out of the web API.
async function safe<T>(operation: () => Promise<T>) {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof CalendarProviderError) throw error
    throw new CalendarProviderError("unavailable")
  }
}

export function calendarProvider(credentials: CalendarCredentials, transport: typeof fetch = fetch): CalendarAdapter {
  const adapter = credentials.provider === "icloud" ? caldav(credentials, transport) : cloudCalendar(credentials, transport)

  async function current(tag: string, id: string, version: string) {
    const event = await adapter.get(tag, id)
    requireProvider(event && event.version === version, "conflict")
    return event
  }

  return {
    busy: range => safe(async () => {
      const window = rangeUtc(range)
      return clipBusy(await adapter.busy(window), window)
    }),
    create: (key, range) => safe(() => adapter.create(marker(key), rangeUtc(range, true))),
    get: (key, id) => safe(() => adapter.get(marker(key), id)),
    move: (key, id, version, range) => safe(async () => {
      const tag = marker(key)
      const times = rangeUtc(range, true)
      const event = await current(tag, id, version)
      if (event.start === times.start && event.stop === times.stop) return event
      return adapter.move(tag, id, event.version, times)
    }),
    remove: (key, id, version) => safe(async () => {
      const tag = marker(key)
      const event = await current(tag, id, version)
      return adapter.remove(tag, id, event.version)
    }),
  }
}
