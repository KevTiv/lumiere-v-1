import { createHash } from "node:crypto"
import { z } from "zod"
import type { BusyRange, CalendarAdapter, CalendarCredentials, ManagedBlock } from "./calendar-providers"

const id = z.string().refine(v => /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) <= 18446744073709551615n)
const actor = z.string().regex(/^(?:0x)?[0-9a-f]{64}$/i).transform(v => v.toLowerCase().replace(/^0x/, ""))
const provider = z.enum(["google", "microsoft", "icloud"])
const scope = z.object({ organizationId: id, companyId: id, actor })
const text = z.string().min(1)
const version = text.max(1100)
const timestamp = z.string().datetime()
const range = z.object({ start: timestamp, stop: timestamp })
const selection = scope.extend({ provider })
const requestSchema = z.union([
  scope.extend({ action: z.literal("status") }).strict(),
  selection.extend({ action: z.enum(["enable", "disable", "backgroundon", "backgroundoff"]) }).strict(),
  selection.extend({ action: z.enum(["busy", "pull"]), ...range.shape }).strict(),
  selection.extend({ action: z.enum(["push", "remove", "accept"]), localId: id, version: version.nullable() }).strict(),
])

const credentials = z.union([
  z.object({
    provider: z.enum(["google", "microsoft"]), clientId: text, clientSecret: text,
    refreshToken: text, calendarId: text.optional(), tenantId: text.optional(),
  }).strict(),
  z.object({
    provider: z.literal("icloud"), username: text, appPassword: text, calendarUrl: text,
    timeZone: text.optional(),
  }).strict(),
])
const connectionSchema = scope.extend({
  connectionId: text.max(256), credentials,
}).strict()
const binding = z.object({ remoteId: text.max(4096), baseline: range, lastVersion: version })
const local = range.extend({ cancelled: z.boolean() })
export const jobClaim = z.object({ job: text.nullable(), blocks: z.record(id, local) })
const reservation = z.object({ lease: text, local, binding: binding.nullable() })
const switchState = z.object({ enabled: z.boolean() })
const enrollment = switchState.extend({
  backgroundAvailable: z.boolean().optional(), background: z.boolean().optional(),
  lastRun: z.string().datetime({ offset: true }).nullable().optional(),
  outcome: z.enum(["ok", "review", "error"]).nullable().optional(),
})
const ok = z.object({ ok: z.literal(true) })
const pull = switchState.extend({ bindings: z.record(id, binding) })

type RequestBody = z.infer<typeof requestSchema>
type Scope = z.infer<typeof scope>
type Binding = z.infer<typeof binding>
type Mutation = Pick<Extract<RequestBody, { localId: string }>, "action" | "localId" | "version">
type Context = Scope & { connection: string }
type Write = { localId: string; lease?: string; binding?: Binding | null }
export type IncomingUpdate = Context & Required<Write>
type Incoming = Omit<Mutation, "action"> & {
  action: "receive"
  remote: BusyRange | null
  receive: (update: IncomingUpdate) => Promise<unknown>
}
export type Authority = (body: Context & { action: RequestBody["action"] | "verify" | "release" | "commit" } & Partial<Write>) => Promise<unknown>

export class CalendarBridgeError extends Error {
  code: "invalid" | "denied" | "conflict" | "unavailable"
  constructor(code: CalendarBridgeError["code"]) {
    super(code)
    this.code = code
  }
}

function digest(parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

function connectionFor(row: z.infer<typeof connectionSchema>) {
  const target = scope.parse(row)
  const account = row.credentials
  // Rotate connectionId whenever the provider account changes. Token rotation
  // alone must not sever an existing account's managed event references.
  const key = digest([target.organizationId, target.companyId, target.actor, row.connectionId, account.provider,
    ...(account.provider === "icloud" ? [account.username, account.calendarUrl]
      : [account.clientId, account.tenantId ?? "", account.calendarId ?? ""])])
  return { account, context: { ...target, connection: key } }
}

function scopeKey(target: Scope) {
  return [target.organizationId, target.companyId, target.actor].join(":")
}

// The worker and browser must derive identical connection and managed block IDs.
// Keep credentials out of all bridge commands, including non-enrolled claims.
export function calendarConnections(raw: string | undefined, target?: Scope) {
  const rows = z.array(connectionSchema).parse(JSON.parse(raw || "[]"))
    .filter(row => !target || scopeKey(row) === scopeKey(target))
  if (new Set(rows.map(scopeKey)).size !== rows.length) throw new CalendarBridgeError("unavailable")
  return rows.map(connectionFor)
}

function times({ start, stop }: BusyRange) { return { start, stop } }
function equal(a: BusyRange, b: BusyRange) { return a.start === b.start && a.stop === b.stop }
function conflict(): never { throw new CalendarBridgeError("conflict") }

export async function changeCalendarBlock(
  request: Mutation | Incoming, connect: () => CalendarAdapter, send: Authority, context: Context,
  expected?: z.infer<typeof local>,
) {
  const { action, localId, version } = request
  const key = digest([context.connection, localId])
  // Only the worker can supply an inbound operation. Browser input does
  // not accept "receive" and cannot attach a job or provide a binding.
  const reserve = action === "receive" ? "accept" : action
  const locked = reservation.parse(await send({ ...context, action: reserve, localId }))
  const { binding: previous, local: source, lease } = locked
  const current = { ...context, localId, lease }
  let saved = false
  try {
    // A worker must not publish a new time that it never checked for busy conflicts.
    if (expected && (!equal(source, expected) || source.cancelled !== expected.cancelled)) conflict()
    if ((action === "push" && source.cancelled) || (action === "remove" && !source.cancelled)) conflict()
    if (!previous && (action !== "push" || version !== null)) conflict()
    const adapter = connect()
    const remote = previous ? await adapter.get(key, previous.remoteId) : null
    if ((remote?.version ?? null) !== version || (previous && !remote && reserve !== "accept")) conflict()
    // Reauthorize after the provider read. A changed, revoked or concurrently
    // cancelled source must never be published from a stale browser snapshot.
    const checked = z.object({ local }).parse(await send({ ...current, action: "verify" })).local
    if (!equal(source, checked) || source.cancelled !== checked.cancelled) conflict()
    let result: ManagedBlock | null
    if (action === "receive") {
      if (!expected || !previous || source.cancelled || !equal(source, previous.baseline)
        || (remote ? !request.remote || !equal(remote, request.remote) : request.remote !== null)) conflict()
      result = remote
    } else if (action === "accept") {
      if (remote ? source.cancelled || !equal(source, remote) : !source.cancelled) conflict()
      result = remote
    } else if (action === "remove") {
      if (!remote) conflict()
      await adapter.remove(key, remote.id, remote.version)
      result = null
    } else {
      result = remote
        ? await adapter.move(key, remote.id, remote.version, times(source))
        : await adapter.create(key, times(source))
      if (!equal(source, result)) conflict()
    }
    const update = result ? binding.parse({ remoteId: result.id, lastVersion: result.version, baseline: times(result) }) : null
    if (action === "receive") {
      ok.parse(await request.receive({ ...current, binding: update }))
    }
    ok.parse(await send({ ...current, action: "commit", binding: update }))
    saved = true
    return { ok: true }
  } finally {
    if (!saved) await send({ ...current, action: "release" }).catch(() => undefined)
  }
}

export async function syncCalendar(
  payload: unknown,
  configuration: string | undefined,
  send: Authority,
  connect: (account: CalendarCredentials) => CalendarAdapter,
) {
  const parsed = requestSchema.safeParse(payload)
  if (!parsed.success) throw new CalendarBridgeError("invalid")
  const input = parsed.data
  const target = scope.parse(input)
  const [selected] = calendarConnections(configuration, target)
  if (!selected) {
    // When any accounts are provisioned, authenticate even a negative discovery
    // response so an actor cannot enumerate colleagues' provider connections.
    if (configuration) await send({ ...target, action: "status", connection: "0".repeat(64) })
    if (input.action !== "status") throw new CalendarBridgeError("denied")
    return { connected: false, enabled: false, provider: null }
  }
  const { account, context } = selected
  const provider = account.provider
  if ("provider" in input && input.provider !== provider) {
    await send({ ...context, action: "status" })
    throw new CalendarBridgeError("denied")
  }
  if ("localId" in input) {
    return changeCalendarBlock(input, () => connect(account), send, context)
  }
  if (!("start" in input)) {
    const status = enrollment.parse(await send({ ...context, action: input.action }))
    return { connected: true, provider, ...status }
  }
  const data = await calendarSnapshot(input.action, input, context, send, () => connect(account))
  return input.action === "busy" ? { provider, busy: data.busy } : { provider, ...data }
}

export async function calendarSnapshot(
  action: "busy" | "pull", input: BusyRange, context: Context, send: Authority, connect: () => CalendarAdapter,
) {
  const response = await send({ ...context, action })
  if (!switchState.parse(response).enabled) throw new CalendarBridgeError("denied")
  const duration = Date.parse(input.stop) - Date.parse(input.start)
  if (!(duration > 0 && duration <= 31 * 86400000)) throw new CalendarBridgeError("invalid")
  const adapter = connect()
  const busy = (await adapter.busy(times(input))).map(times)
  const bindings = []
  if (action === "pull") {
    const rows = Object.entries(pull.parse(response).bindings)
    // Keep requests bounded without sending all remote identifiers in parallel.
    for (let index = 0; index < rows.length; index += 4) {
      const group = await Promise.all(rows.slice(index, index + 4).map(async ([localId, row]) => {
        const remote = await adapter.get(digest([context.connection, localId]), row.remoteId)
        return {
          localId, baseline: row.baseline, lastVersion: row.lastVersion,
          remote: remote ? times(remote) : null, version: remote?.version ?? null,
        }
      }))
      bindings.push(...group)
    }
  }
  if (!switchState.parse(await send({ ...context, action: "busy" })).enabled) throw new CalendarBridgeError("denied")
  return { busy, bindings }
}
