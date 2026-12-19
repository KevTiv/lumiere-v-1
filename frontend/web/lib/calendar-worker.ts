import { z } from "zod"
import {
  type Authority, type IncomingUpdate, CalendarBridgeError, calendarConnections, calendarSnapshot, changeCalendarBlock, jobClaim,
} from "./calendar-bridge"
import { overlapsBusyTime, planBlocks, syncWindow, timeRange, type TimeRange } from "./calendar-plan"
import { calendarProvider, CalendarProviderError } from "./calendar-providers"

type Connection = ReturnType<typeof calendarConnections>[number]
type Outcome = "ok" | "review" | "error"
type Command = (Parameters<Authority>[0] & { job: string })
  | (IncomingUpdate & { action: "receive"; job: string })
  | (Connection["context"] & ({ action: "claim" } | { action: "finish"; job: string; outcome: Outcome }))
type Submit = (body: Command, deadline?: AbortSignal) => Promise<unknown>
const finished = z.object({ ok: z.literal(true) })

function submitter(env: NodeJS.ProcessEnv, transport: typeof fetch): Submit {
  const base = new URL(env.LUMIERE_API_SERVER_URL ?? "")
  const bridge = env.LUMIERE_WORK_BRIDGE_SECRET
  const worker = env.LUMIERE_CALENDAR_WORKER_SECRET
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || !bridge || !worker || bridge === worker || bridge.trim() !== bridge || worker.trim() !== worker
    || Buffer.byteLength(bridge) < 32 || Buffer.byteLength(worker) < 32) throw new CalendarBridgeError("invalid")
  const target = base.href.replace(/\/$/, "") + "/v1/calendar/bridge"
  return async (command, deadline) => {
    const timeout = AbortSignal.timeout(10_000)
    const response = await transport(target, {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
      signal: deadline ? AbortSignal.any([deadline, timeout]) : timeout,
      headers: { "Content-Type": "application/json", "x-lumiere-work-bridge": bridge, "x-lumiere-calendar-worker": worker },
      body: JSON.stringify(command),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new CalendarBridgeError(response.status === 409 ? "conflict" : "unavailable")
    }
    return response.json()
  }
}

async function synchronize({ context, account }: Connection, submit: Submit, transport: typeof fetch, now: Date) {
  // Leave time for finalization within the gateway's 180 second lease. The
  // gateway independently verifies the job and actor on every operation.
  const deadline = AbortSignal.timeout(145_000)
  const { job, blocks } = jobClaim.parse(await submit({ ...context, action: "claim" }, deadline))
  if (!job) return "skipped"
  const send: Authority = command => submit({ ...command, job }, deadline)
  const receive = (update: IncomingUpdate) => submit({ ...update, job, action: "receive" }, deadline)
  let outcome: Outcome = "ok"
  try {
    const adapter = calendarProvider(account, (url, init) => transport(url, {
      ...init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
    }))
    const window = syncWindow(now)
    const data = await calendarSnapshot("pull", window, context, send, () => adapter)
    const locals = new Map(Object.entries(blocks).map(([id, block]) => [id, block.cancelled ? null : block]))
    // Precheck the blocks we can see. The reducer must verify the original
    // time and check the full ERP calendar atomically before an inbound edit.
    const occupied = Object.entries(blocks).filter(([, block]) => !block.cancelled)
      .map(([id, block]) => ({ id, ...timeRange(block) }))
    const plan = planBlocks(locals, { ...data, provider: account.provider }, window,
      (id, range) => !overlapsBusyTime(range, occupied.filter(event => event.id !== id)))
    const published: TimeRange[] = []
    const horizon = timeRange(window)
    const covered = (range: TimeRange) => range.start >= horizon.start && range.stop <= horizon.stop
    for (const { action, localId, version, remote } of plan) {
      deadline.throwIfAborted()
      const expected = blocks[localId]
      if (!expected || action === "conflict") {
        outcome = "review"
        continue
      }
      // A linked event might have moved beyond the checked window. Leave
      // either side untouched when the change would cross that boundary.
      const range = timeRange(expected)
      if ((action !== "accept" && (!covered(range) || (remote && !covered(timeRange(remote)))))
        || (action === "push" && overlapsBusyTime(range, published))) {
        outcome = "review"
        continue
      }
      if (action === "push") published.push(range)
      const change = action === "receive" ? { action, localId, version, remote, receive } as const
        : { action, localId, version } as const
      try {
        await changeCalendarBlock(change, () => adapter, send, context, expected)
      } catch (error) {
        // A single busy destination must not keep delaying independent blocks.
        if (action !== "receive" || !(error instanceof CalendarBridgeError) || error.code !== "conflict") throw error
        outcome = "review"
      }
    }
  } catch (error) {
    outcome = (error instanceof CalendarBridgeError || error instanceof CalendarProviderError) && error.code === "conflict"
      ? "review" : "error"
  }
  finished.parse(await submit({ ...context, action: "finish", job, outcome }))
  return outcome
}

// Each process can poll the same configuration. Rust grants only due, opted-in
// jobs. An expired grant or a provider failure is isolated to its account.
export function calendarWorker(env: NodeJS.ProcessEnv, transport: typeof fetch = fetch) {
  const connections = calendarConnections(env.LUMIERE_CALENDAR_CONNECTIONS)
  if (!connections.length) throw new CalendarBridgeError("invalid")
  const submit = submitter(env, transport)
  return async (stop?: AbortSignal, clock = () => new Date()) => {
    const totals = { skipped: 0, ok: 0, review: 0, error: 0 }
    for (let i = 0; i < connections.length && !stop?.aborted; i += 4) {
      await Promise.all(connections.slice(i, i + 4).map(async connection => {
        try {
          const outcome = await synchronize(connection, submit, transport, clock())
          totals[outcome]++
        } catch {
          totals.error++
        }
      }))
    }
    return totals
  }
}
