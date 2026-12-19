import assert from "node:assert/strict"
import test from "node:test"
import { syncCalendar } from "./calendar-bridge"
import { calendarWorker } from "./calendar-worker"
import type { Span } from "./calendar-plan"

const scope = { actor: "bc".repeat(32), organizationId: "18446744073709551615", companyId: "9" }
const account = {
  ...scope, connectionId: "primary",
  credentials: { provider: "google", clientId: "test", clientSecret: "client-secret", refreshToken: "refresh-secret" },
}
const env = {
  NODE_ENV: "test" as const,
  LUMIERE_API_SERVER_URL: "https://gateway.test/", LUMIERE_WORK_BRIDGE_SECRET: "b".repeat(32),
  LUMIERE_CALENDAR_WORKER_SECRET: "w".repeat(32), LUMIERE_CALENDAR_CONNECTIONS: JSON.stringify([account]),
}
const when = { start: "2030-07-08T10:00:00.000Z", stop: "2030-07-08T10:30:00.000Z" }
const moved = { start: "2030-07-09T10:00:00.000Z", stop: "2030-07-09T10:30:00.000Z" }
const clock = () => new Date("2030-07-01T10:00:00.000Z")
const google = "https://www.googleapis.com/calendar/v3"
const events = google + "/calendars/primary/events"
const gateway = env.LUMIERE_API_SERVER_URL + "v1/calendar/bridge"

type Binding = { remoteId: string; baseline: Span; lastVersion: string }
function fixture() {
  const commands: string[] = []
  const writes: string[] = []
  const state = {
    enabled: true, blocked: false, reject: "", race: false, providerFailed: false,
    remote: when, version: '"one"', local: { ...when, cancelled: false },
    removed: false, blockInbound: false, stale: "",
    id: "", binding: null as Binding | null, outcome: "", connection: "",
  }
  const transport: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    assert.equal(init?.credentials, "omit")
    assert.equal(init?.redirect, "error")
    assert.ok(init?.signal)
    if (url === gateway) {
      assert.equal(headers.get("x-lumiere-work-bridge"), env.LUMIERE_WORK_BRIDGE_SECRET)
      assert.equal(headers.get("x-lumiere-calendar-worker"), env.LUMIERE_CALENDAR_WORKER_SECRET)
      assert.equal(headers.has("authorization") || headers.has("cookie"), false)
      assert.doesNotMatch(String(init.body), /client-secret|refresh-secret|access-token/)
      const body = JSON.parse(String(init.body))
      commands.push(body.action)
      assert.equal(body.actor, scope.actor)
      assert.equal(body.organizationId, scope.organizationId)
      assert.equal(body.companyId, scope.companyId)
      assert.match(body.connection, /^[0-9a-f]{64}$/)
      if (body.action !== "claim") assert.equal(body.job, "job-id")
      if (body.action === state.reject) return new Response(null, { status: 403 })
      switch (body.action) {
        case "claim":
          state.connection = body.connection
          return Response.json(state.enabled ? { job: "job-id", blocks: { 8: state.local } } : { job: null, blocks: {} })
        case "pull": return Response.json({ enabled: true, bindings: state.binding ? { 8: state.binding } : {} })
        case "busy": return Response.json({ enabled: true })
        case "push": case "remove": case "accept":
          assert.equal(body.localId, "8")
          return Response.json({
            lease: "item-id", local: state.race ? { ...state.local, ...moved } : state.local,
            binding: state.stale === "baseline" ? { ...state.binding, baseline: moved } : state.binding,
          })
        case "verify": return Response.json({ local: state.local })
        case "receive":
          assert.equal(body.lease, "item-id")
          assert.equal(body.localId, "8")
          assert.deepEqual(body.binding, state.removed ? null : {
            remoteId: state.id, baseline: state.remote, lastVersion: state.version,
          })
          if (state.blockInbound) return new Response(null, { status: 409 })
          state.local = state.removed ? { ...state.local, cancelled: true } : { ...state.remote, cancelled: false }
          return Response.json({ ok: true })
        case "commit":
          assert.equal(body.lease, "item-id")
          state.binding = body.binding
          return Response.json({ ok: true })
        case "release": return Response.json({ ok: true })
        case "finish":
          state.outcome = body.outcome
          return Response.json({ ok: true })
        default: throw new Error("Unrecognized action")
      }
    }
    assert.equal(headers.has("x-lumiere-work-bridge") || headers.has("x-lumiere-calendar-worker"), false)
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "access-token" })
    assert.equal(headers.get("authorization"), "Bearer access-token")
    if (url === google + "/freeBusy") {
      if (state.providerFailed) return new Response(null, { status: 503 })
      const busy = state.blocked ? [{ start: when.start, end: when.stop }] : []
      return Response.json({ calendars: { primary: { busy } } })
    }
    if (init.method === "GET") {
      assert.equal(url, events + "/" + state.id)
      if (state.removed) return new Response(null, { status: 404 })
      const stale = commands.at(-1) === "accept" ? state.stale : ""
      const current = stale === "times" ? when : state.remote
      return Response.json({
        id: state.id, status: "confirmed", visibility: "private", etag: stale === "version" ? '"other"' : state.version,
        start: { dateTime: current.start }, end: { dateTime: current.stop },
        extendedProperties: { private: { lumiereBlock: state.id } },
      })
    }
    if (init.method === "POST") {
      assert.equal(url, events + "?sendUpdates=none")
      const body = JSON.parse(String(init.body))
      assert.equal(body.summary, "Work review")
      assert.equal(body.visibility, "private")
      assert.equal(body.start.dateTime, state.local.start)
      state.id = body.id
    } else {
      assert.equal(url, events + "/" + state.id + "?sendUpdates=none")
      assert.equal(headers.get("if-match"), state.version)
      state.version = '"two"'
      state.remote = state.local
    }
    writes.push(init.method!)
    return Response.json({})
  }
  const poll = calendarWorker(env, transport)
  return { state, commands, writes, run: () => poll(undefined, clock) }
}

test("closed-browser worker reuses the enrolled connection and manages only versioned private blocks", async () => {
  const { state, commands, writes, run } = fixture()
  assert.equal((await run()).ok, 1)
  assert.deepEqual(commands, ["claim", "pull", "busy", "push", "verify", "commit", "finish"])
  assert.equal(state.outcome, "ok")
  assert.deepEqual(state.binding, { remoteId: state.id, baseline: when, lastVersion: '"one"' })
  assert.match(state.id, /^[0-9a-f]{64}$/)
  const status = { enabled: true, backgroundAvailable: true, background: true, outcome: "ok", lastRun: clock().toISOString() }
  const result = await syncCalendar({ ...scope, action: "backgroundon", provider: "google" }, env.LUMIERE_CALENDAR_CONNECTIONS,
    async body => {
      assert.equal(body.action, "backgroundon")
      assert.equal(body.connection, state.connection)
      return { ...status, job: "must-not-leak" }
    }, () => assert.fail())
  assert.deepEqual(result, { connected: true, provider: "google", ...status })
  assert.equal((await run()).ok, 1)
  assert.deepEqual(writes, ["POST"])
  state.local = { ...moved, cancelled: false }
  assert.equal((await run()).ok, 1)
  assert.deepEqual(state.binding, { remoteId: state.id, baseline: moved, lastVersion: '"two"' })
  state.local.cancelled = true
  assert.equal((await run()).ok, 1)
  assert.deepEqual(writes, ["POST", "PATCH", "DELETE"])
  assert.equal(state.binding, null)
})

test("disabled or not due never contacts providers, and a revoked verification releases without writing", async () => {
  const { state, commands, writes, run } = fixture()
  state.enabled = false
  assert.equal((await run()).skipped, 1)
  assert.deepEqual(commands, ["claim"])
  state.enabled = true
  state.reject = "verify"
  assert.equal((await run()).error, 1)
  assert.equal(state.outcome, "error")
  assert.deepEqual(commands.slice(-3), ["verify", "release", "finish"])
  assert.deepEqual(writes, [])
})

test("local edits after the claim and unavailable provider time are never published", async () => {
  const { state, commands, writes, run } = fixture()
  state.race = true
  assert.equal((await run()).review, 1)
  assert.deepEqual(commands.slice(-3), ["push", "release", "finish"])
  state.race = false
  state.blocked = true
  assert.equal((await run()).review, 1)
  assert.equal(state.outcome, "review")
  state.providerFailed = true
  assert.equal((await run()).error, 1)
  assert.equal(state.outcome, "error")
  assert.deepEqual(writes, [])
})

test("a managed provider move and deletion are received and committed only under a verified item lease", async () => {
  const { state, commands, writes, run } = fixture()
  assert.equal((await run()).ok, 1)
  state.remote = moved
  state.version = '"changed"'
  assert.equal((await run()).ok, 1)
  assert.deepEqual(commands.slice(-5), ["accept", "verify", "receive", "commit", "finish"])
  assert.deepEqual(state.binding, { remoteId: state.id, baseline: moved, lastVersion: state.version })
  assert.deepEqual(state.local, { ...moved, cancelled: false })
  state.removed = true
  assert.equal((await run()).ok, 1)
  assert.deepEqual(commands.slice(-5), ["accept", "verify", "receive", "commit", "finish"])
  assert.deepEqual(state.local, { ...moved, cancelled: true })
  assert.equal(state.binding, null)
  assert.deepEqual(writes, ["POST"])
})

test("changes between planning and receipt, or outside the checked window, require review", async () => {
  const { state, commands, writes, run } = fixture()
  assert.equal((await run()).ok, 1)
  state.remote = moved
  state.version = '"changed"'
  for (const stale of ["version", "times", "baseline"]) {
    state.stale = stale
    assert.equal((await run()).review, 1)
    assert.deepEqual(commands.slice(-2), ["release", "finish"])
  }
  state.stale = ""
  state.remote = { start: "2030-09-10T10:00:00.000Z", stop: "2030-09-10T10:30:00.000Z" }
  assert.equal((await run()).review, 1)
  assert.deepEqual(commands.slice(-2), ["busy", "finish"])
  assert.equal(commands.includes("receive"), false)
  assert.deepEqual(state.local, { ...when, cancelled: false })
  assert.deepEqual(state.binding?.baseline, when)
  assert.deepEqual(writes, ["POST"])
})

test("reducer conflicts and simultaneous edits release the lease without changing the baseline", async () => {
  const { state, commands, writes, run } = fixture()
  assert.equal((await run()).ok, 1)
  state.remote = moved
  state.version = '"changed"'
  state.blockInbound = true
  assert.equal((await run()).review, 1)
  assert.deepEqual(commands.slice(-3), ["receive", "release", "finish"])
  state.local.cancelled = true
  assert.equal((await run()).review, 1)
  assert.deepEqual(state.binding?.baseline, when)
  state.local = { ...moved, cancelled: false }
  assert.equal((await run()).ok, 1)
  assert.deepEqual(state.binding?.baseline, moved)
  assert.deepEqual(writes, ["POST"])
})

test("browser cannot send worker commands, add a lease, or enroll another provider", async () => {
  const actions: string[] = []
  for (const body of [{ action: "claim" }, { action: "finish" }, { action: "status", job: "forged" },
    { action: "receive", provider: "google", localId: "8", version: null },
    { action: "backgroundon", provider: "google", job: "forged" }, { action: "backgroundon", provider: "icloud" }]) {
    await assert.rejects(syncCalendar({ ...scope, ...body }, env.LUMIERE_CALENDAR_CONNECTIONS,
      async command => { actions.push(command.action) }, () => assert.fail()))
  }
  assert.deepEqual(actions, ["status"])
})

test("worker rejects duplicate accounts and missing, short or shared service secrets", () => {
  for (const key of ["", "weak", env.LUMIERE_WORK_BRIDGE_SECRET]) {
    assert.throws(() => calendarWorker({ ...env, LUMIERE_CALENDAR_WORKER_SECRET: key }))
  }
  assert.throws(() => calendarWorker({ ...env, LUMIERE_CALENDAR_CONNECTIONS: JSON.stringify([account, account]) }))
  assert.throws(() => calendarWorker({ ...env, LUMIERE_CALENDAR_CONNECTIONS: "[]" }))
})

test("failed claims do not block other companies and shutdown stops scheduling new jobs", async () => {
  const companies = ["1", "2", "3", "4", "5"]
  const config = JSON.stringify(companies.map(companyId => ({ ...account, companyId })))
  const claims: string[] = []
  const stop = new AbortController()
  const poll = calendarWorker({ ...env, LUMIERE_CALENDAR_CONNECTIONS: config }, async (url, init) => {
    assert.equal(url, gateway)
    const body = JSON.parse(String(init?.body))
    assert.equal(body.action, "claim")
    claims.push(body.companyId)
    if (body.companyId === "1") {
      stop.abort()
      return new Response(null, { status: 403 })
    }
    return Response.json({ job: null, blocks: {} })
  })
  assert.deepEqual(await poll(stop.signal), { skipped: 3, ok: 0, review: 0, error: 1 })
  assert.deepEqual(claims, companies.slice(0, 4))
  assert.deepEqual(await poll(), { skipped: 4, ok: 0, review: 0, error: 1 })
  assert.equal(claims.at(-1), "5")
})
