import { setTimeout as sleep } from "node:timers/promises"
import { calendarWorker } from "../lib/calendar-worker"

async function main() {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== "--once")) {
    console.error("Usage: node --import tsx scripts/calendar-worker.ts [--once]")
    process.exitCode = 2
    return
  }
  const poll = calendarWorker(process.env)
  const stop = new AbortController()
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => stop.abort())
  }
  while (!stop.signal.aborted) {
    const totals = await poll(stop.signal)
    // Never log upstream exceptions, identities, provider IDs or credentials.
    console.info("Calendar worker", totals)
    if (args[0] === "--once") {
      if (totals.error) process.exitCode = 1
      return
    }
    if (!stop.signal.aborted) await sleep(60_000, undefined, { signal: stop.signal }).catch(() => undefined)
  }
}

main().catch(() => {
  console.error("Calendar worker initialization failed. Check service configuration.")
  process.exitCode = 1
})
