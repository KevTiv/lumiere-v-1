import { registerHooks } from "node:module"
import assert from "node:assert/strict"
import test from "node:test"
import { syncCalendar } from "./calendar-bridge"
import type { CalendarAdapter, ManagedBlock } from "./calendar-providers"

const scope = { organizationId: "18446744073709551615", companyId: "2", actor: "ab".repeat(32) }
const provider = "google"
const account = { ...scope, connectionId: "staff-calendar", credentials: {
  provider, clientId: "client", clientSecret: "client-secret", refreshToken: "refresh-secret",
} }
const range = { start: "2030-01-01T10:00:00.000Z", stop: "2030-01-01T10:30:00.000Z" }
const moved = { start: "2030-01-02T10:00:00.000Z", stop: "2030-01-02T10:30:00.000Z" }
const push = { ...scope, provider, action: "push", localId: "8", version: null }
const pull = { ...scope, provider, action: "pull", ...range }
type Authority = Parameters<Parameters<typeof syncCalendar>[2]>[0]

function fixture() {
  const calls: string[] = []
  const state = {
    enabled: true, local: { ...range, cancelled: false }, remote: null as ManagedBlock | null,
    binding: null as Authority["binding"], raced: false, revoked: false, key: "",
  }
  async function send(body: Authority) {
    calls.push(body.action)
    assert.equal(body.organizationId, scope.organizationId)
    assert.equal(body.companyId, scope.companyId)
    assert.equal(body.actor, scope.actor)
    assert.match(body.connection, /^[0-9a-f]{64}$/)
    assert.doesNotMatch(JSON.stringify(body), /client-secret|refresh-secret/)
    if (state.revoked) throw new Error("Permission denied")
    switch (body.action) {
      case "enable": case "disable": return { enabled: (state.enabled = body.action === "enable") }
      case "busy": case "status": return { enabled: state.enabled }
      case "pull": return { enabled: state.enabled, bindings: state.binding ? { "8": state.binding } : {} }
      case "verify": return { local: state.raced ? { ...state.local, ...moved } : state.local }
      case "release": return { ok: true }
      case "commit": {
        assert.equal(body.lease, "opaque-lease")
        state.binding = body.binding
        return { ok: true }
      }
      default:
        if (!state.enabled) throw new Error("Permission denied")
        return { lease: "opaque-lease", local: state.local, binding: state.binding }
    }
  }
  const adapter: CalendarAdapter = {
    async busy() { calls.push("provider:busy"); return [{ ...range, privateTitle: "personal" }] },
    async create(key, times) {
      calls.push("provider:create")
      assert.match(key, /^[a-f0-9]{64}$/)
      assert.deepEqual(times, range)
      state.key = key
      return (state.remote = { ...times, id: "secret-id", version: "one" })
    },
    async get(key, id) {
      calls.push("provider:get")
      assert.equal(key, state.key)
      assert.equal(id, "secret-id")
      return state.remote
    },
    async move(key, id, version, times) {
      calls.push("provider:move")
      assert.equal(key, state.key)
      assert.equal(version, state.remote?.version)
      return (state.remote = { ...times, id, version: "updated" })
    },
    async remove(key, id, version) {
      calls.push("provider:remove")
      assert.equal(key, state.key)
      assert.equal(id, state.remote?.id)
      assert.equal(version, state.remote?.version)
      state.remote = null
    },
  }
  function run(payload: unknown, env = JSON.stringify([account])) {
    return syncCalendar(payload, env, send, () => adapter)
  }
  return { calls, state, run }
}

test("scope mismatches, actor switches, revoked access, disabled sync and forged inputs never contact providers", async () => {
  const { calls, state, run } = fixture()
  assert.deepEqual(await run({ ...scope, action: "status" }), { connected: true, provider, enabled: true })
  for (const bad of [{ actor: "ee".repeat(32) }, { companyId: "3" }, { organizationId: "1" }]) {
    assert.deepEqual(await run({ ...scope, action: "status" }, JSON.stringify([{ ...account, ...bad }])),
      { connected: false, enabled: false, provider: null })
  }
  for (const bad of [{ localId: "x" }, { actor: "a" }, { companyId: "0" }, { provider: "icloud" },
    { remoteId: "secret-id" }, { start: range.start }, { connection: "forged" }, { action: "commit" }]) {
    await assert.rejects(run({ ...push, ...bad }))
  }
  await assert.rejects(run(push, JSON.stringify([account, account])))
  await run({ ...scope, provider, action: "disable" })
  await assert.rejects(run(pull))
  await assert.rejects(run(push))
  await run({ ...scope, provider, action: "enable" })
  state.revoked = true
  await assert.rejects(run(push))
  assert.equal(calls.some(name => name.startsWith("provider:")), false)
})

test("only source times reach a managed create, pull redacts IDs and a versioned move updates the baseline", async () => {
  const { calls, state, run } = fixture()
  assert.deepEqual(await run(push), { ok: true })
  assert.deepEqual(calls, ["push", "verify", "provider:create", "commit"])
  assert.deepEqual(await run(pull), { provider, busy: [range], bindings: [
    { localId: "8", baseline: range, remote: range, lastVersion: "one", version: "one" },
  ] })
  state.local = { ...moved, cancelled: false }
  await run({ ...push, version: "one" })
  assert.deepEqual(state.binding, { remoteId: "secret-id", baseline: moved, lastVersion: "updated" })
  await assert.rejects(run({ ...push, action: "remove", version: "updated" }))
  state.local.cancelled = true
  await run({ ...push, action: "remove", version: "updated" })
  assert.equal(state.binding, null)
  assert.equal(state.remote, null)
})

test("stale versions or changed local sources release the lease without a write", async () => {
  const { calls, state, run } = fixture()
  state.raced = true
  await assert.rejects(run(push), /conflict/)
  assert.deepEqual(calls, ["push", "verify", "release"])
  state.raced = false
  await run(push)
  calls.length = 0
  await assert.rejects(run({ ...push, version: "stale" }), /conflict/)
  assert.deepEqual(calls, ["push", "provider:get", "release"])
  state.remote = null
  await assert.rejects(run(push), /conflict/)
})

test("incoming changes advance the baseline only after matching authorized local edits", async () => {
  const { calls, state, run } = fixture()
  await run(push)
  const accept = { ...push, action: "accept", version: "two" }
  state.remote = { ...moved, id: "secret-id", version: "two" }
  await assert.rejects(run(accept), /conflict/)
  state.local = { ...moved, cancelled: false }
  await run(accept)
  assert.deepEqual(state.binding, { remoteId: "secret-id", lastVersion: "two", baseline: moved })
  state.remote = null
  await assert.rejects(run({ ...accept, version: null }), /conflict/)
  state.local.cancelled = true
  await run({ ...accept, version: null })
  assert.equal(state.binding, null)
  assert.equal(calls.includes("provider:remove"), false)
})

test("same-origin route isolates credentials and rechecks access before disclosing busy times", async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === "server-only" ? { url: "data:text/javascript,export{}", shortCircuit: true } : next(specifier, context)
  } })
  const { POST } = await import("../app/api/calendar/sync/route").finally(() => hooks.deregister())
  const env = {
    WORKOS_CLIENT_ID: "", LUMIERE_API_SERVER_URL: "https://api.test", LUMIERE_WORK_BRIDGE_SECRET: "x".repeat(32),
    LUMIERE_CALENDAR_CONNECTIONS: JSON.stringify([account]),
  }
  for (const [k, v] of Object.entries(env)) {
    const saved = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (saved === undefined) delete process.env[k]
      else process.env[k] = saved
    })
  }
  let revoked = false
  let revokeOnRead = false
  const calls = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(init.redirect, "error")
    if (url === "https://api.test/v1/calendar/bridge") {
      assert.equal(headers.get("authorization"), "Bearer user-session")
      assert.equal(headers.get("x-lumiere-work-bridge"), env.LUMIERE_WORK_BRIDGE_SECRET)
      assert.doesNotMatch(String(init.body), /refresh-secret|client-secret/)
      return revoked ? Response.json({ reason: "private" }, { status: 403 }) : Response.json({ enabled: true })
    }
    assert.equal(headers.has("x-lumiere-work-bridge"), false)
    if (url === "https://oauth2.googleapis.com/token") {
      assert.equal(headers.has("authorization"), false)
      return Response.json({ access_token: "google-token" })
    }
    assert.equal(url, "https://www.googleapis.com/calendar/v3/freeBusy")
    assert.equal(headers.get("authorization"), "Bearer google-token")
    revoked = revokeOnRead
    return Response.json({ calendars: { primary: { busy: [{ start: range.start, end: range.stop, name: "secret" }] } } })
  })
  const call = (origin = "https://app.test") => POST(new Request("https://app.test/api/calendar/sync", {
    method: "POST",
    headers: { origin, authorization: "Bearer user-session", "content-type": "application/json", "x-lumiere-work-bridge": "forged" },
    body: JSON.stringify({ ...pull, action: "busy" }),
  }))
  assert.equal((await call("https://foreign.test")).status, 403)
  assert.equal(calls.mock.callCount(), 0)
  const success = await call()
  assert.equal(success.status, 200)
  assert.match(success.headers.get("cache-control") ?? "", /no-store/)
  assert.deepEqual(await success.json(), { provider, busy: [range] })
  revokeOnRead = true
  const denied = await call()
  assert.equal(denied.status, 403)
  assert.deepEqual(await denied.json(), { error: "denied" })
})
