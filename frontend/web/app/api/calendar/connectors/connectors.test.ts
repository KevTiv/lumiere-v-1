import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import {
  CalendarConnectorError,
  CalendarConnectorStore,
  discoverIcloudCalendars,
  suggestMergedRange,
  type OAuthProviderConfig,
} from "./_connector-service"
import { calendarWorker } from "../../../../lib/calendar-worker"
import { calendarEventIcs } from "../../../(modules)/calendar/ical-export"
import { previewCalendarFile } from "../../../(modules)/calendar/ical-import"
import type { Span } from "../../../../lib/calendar-plan"

const scope = { organizationId: "7", companyId: "2", actor: "ab".repeat(32) }
const key = randomBytes(32)
const makeAppPassword = () => Array.from({ length: 4 }, () => randomBytes(2).toString("hex")).join("-")
const redirectUri = "https://erp.example.test/api/calendar/connectors/oauth/callback"

const googleConfig: OAuthProviderConfig = {
  provider: "google",
  clientId: "google-client-id",
  clientSecret: "google-client-secret",
}

const microsoftConfig: OAuthProviderConfig = {
  provider: "microsoft",
  clientId: "ms-client-id",
  clientSecret: "ms-client-secret",
  tenantId: "common",
}

test("Google and Microsoft self-service OAuth PKCE connect, replay protection, revoke, and reconnect", async () => {
  for (const config of [googleConfig, microsoftConfig]) {
    const store = new CalendarConnectorStore(key)
    const now = new Date("2030-07-01T10:00:00.000Z")
    const started = store.startOAuth(scope, config, redirectUri, now)
    assert.match(started.authorizationUrl, /code_challenge_method=S256/)
    assert.ok(started.authorizationUrl.includes(`state=${started.state}`))
    assert.ok(!started.authorizationUrl.includes("client-secret"))

    const oauthCalls: string[] = []
    const transport: typeof fetch = async (input, init) => {
      const url = String(input)
      oauthCalls.push(url)
      if (url.includes("/token")) {
        const form = new URLSearchParams(String(init?.body))
        assert.equal(form.get("grant_type"), "authorization_code")
        assert.ok((form.get("code_verifier") ?? "").length >= 43)
        return Response.json({
          access_token: `${config.provider}-access-1`,
          refresh_token: `${config.provider}-refresh-1`,
          expires_in: 3600,
        })
      }
      return new Response(null, { status: 200 })
    }

    const first = await store.completeOAuthCallback(
      scope,
      config,
      { code: "auth-code-1", state: started.state, redirectUri, accountLabel: `ops@${config.provider}.test` },
      transport,
      now,
    )
    assert.equal(first.status, "active")
    assert.equal(store.activeConnectionsCount(scope, config.provider), 1)

    // State nonce replay must fail.
    await assert.rejects(
      store.completeOAuthCallback(scope, config, { code: "auth-code-1", state: started.state, redirectUri }, transport, now),
      (err: unknown) => err instanceof CalendarConnectorError && err.code === "conflict",
    )

    // Active credential resolution succeeds.
    const resolved = store.resolveActiveProviderCredentials(first.id, () => ({
      clientId: config.clientId,
      clientSecret: config.clientSecret ?? "",
    }))
    assert.equal(resolved.credentials.provider, config.provider)

    // Disconnect revokes remote token & clears credentials immediately.
    const disconnected = await store.disconnect(scope, config.provider, config, transport, "user_disconnected", now)
    assert.equal(disconnected.remoteRevoked, true)
    assert.equal(disconnected.credentialsPurged, true)
    assert.equal(store.activeConnectionsCount(scope, config.provider), 0)

    // Background worker credential lookup refuses revoked connection.
    assert.throws(
      () => store.resolveActiveProviderCredentials(first.id, () => ({
        clientId: config.clientId,
        clientSecret: config.clientSecret ?? "",
      })),
      (err: unknown) => err instanceof CalendarConnectorError && err.code === "denied",
    )

    // Reconnect creates fresh connection ID & connectionKey with zero duplicates and preserved audit history.
    const restarted = store.startOAuth(scope, config, redirectUri, new Date(now.getTime() + 60_000))
    const second = await store.completeOAuthCallback(
      scope,
      config,
      { code: "auth-code-2", state: restarted.state, redirectUri, accountLabel: `ops@${config.provider}.test` },
      transport,
      new Date(now.getTime() + 65_000),
    )
    assert.notEqual(second.id, first.id)
    assert.notEqual(second.connectionKey, first.connectionKey)
    assert.equal(store.activeConnectionsCount(scope, config.provider), 1)
    const audit = store.auditHistory(scope)
    assert.equal(audit.find(e => e.eventType === "connected")?.detail, "oauth2_pkce")
    const auditTypes = audit.map(e => e.eventType)
    assert.ok(auditTypes.includes("connected"))
    assert.ok(auditTypes.includes("revoked"))
    assert.ok(auditTypes.includes("sync_blocked_revoked"))
    assert.ok(auditTypes.includes("reconnected"))
  }
})

test("iCloud CalDAV discovers principal/calendar, encrypts app-specific password, revokes and reconnects", async () => {
  const transport: typeof fetch = async (input, init) => {
    const url = String(input)
    assert.equal(init?.method, "PROPFIND")
    assert.match(new Headers(init?.headers).get("authorization") ?? "", /^Basic /)
    if (url === "https://caldav.icloud.com/") {
      return new Response(
        `<D:multistatus xmlns:D="DAV:"><D:response><D:propstat><D:prop><D:current-user-principal><D:href>/555123/principal/</D:href></D:current-user-principal></D:prop></D:propstat></D:response></D:multistatus>`,
        { status: 207 },
      )
    }
    if (url === "https://caldav.icloud.com/555123/principal/") {
      return new Response(
        `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:propstat><D:prop><C:calendar-home-set><D:href>https://p14-caldav.icloud.com/555123/calendars/</D:href></C:calendar-home-set></D:prop></D:propstat></D:response></D:multistatus>`,
        { status: 207 },
      )
    }
    return new Response(
      `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
        <D:response><D:href>/555123/calendars/home/</D:href><D:propstat><D:prop>
          <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
          <D:displayname>Work</D:displayname><CS:getctag>ctag-1</CS:getctag>
          <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
        </D:prop></D:propstat></D:response>
        <D:response><D:href>/555123/calendars/tasks/</D:href><D:propstat><D:prop>
          <D:resourcetype><D:collection/><C:calendar/></D:resourcetype>
          <D:displayname>Tasks</D:displayname>
          <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
        </D:prop></D:propstat></D:response>
      </D:multistatus>`,
      { status: 207 },
    )
  }

  const appPassword = makeAppPassword()
  const discovered = await discoverIcloudCalendars("ops@icloud.com", appPassword, transport)
  assert.deepEqual(discovered, [{
    calendarUrl: "https://p14-caldav.icloud.com/555123/calendars/home/",
    displayName: "Work",
    ctag: "ctag-1",
  }])

  const store = new CalendarConnectorStore(key)
  const first = await store.connectIcloud(
    scope,
    { appleId: "ops@icloud.com", appPassword, timeZone: "Africa/Kigali" },
    transport,
  )
  assert.equal(first.provider, "icloud")
  assert.equal(store.auditHistory(scope).find(e => e.eventType === "connected")?.detail, "caldav_app_password")
  assert.equal(first.calendarId, "https://p14-caldav.icloud.com/555123/calendars/home/")
  assert.equal(store.activeConnectionsCount(scope, "icloud"), 1)

  await store.disconnect(scope, "icloud", undefined, transport)
  assert.equal(store.activeConnectionsCount(scope, "icloud"), 0)
  assert.throws(() => store.resolveActiveProviderCredentials(first.id, () => ({ clientId: "", clientSecret: "" })))

  const second = await store.connectIcloud(
    scope,
    { appleId: "ops@icloud.com", appPassword: makeAppPassword(), timeZone: "Africa/Kigali" },
    transport,
  )
  assert.notEqual(second.id, first.id)
  assert.equal(store.activeConnectionsCount(scope, "icloud"), 1)
})

test("closed-browser background sync executes create, reschedule and cancel across Microsoft and iCloud providers", async () => {
  const when: Span = { start: "2030-07-08T10:00:00.000Z", stop: "2030-07-08T10:30:00.000Z" }
  const moved: Span = { start: "2030-07-09T10:00:00.000Z", stop: "2030-07-09T10:30:00.000Z" }
  const clock = () => new Date("2030-07-01T10:00:00.000Z")
  const gateway = "https://gateway.test/v1/calendar/bridge"

  // Microsoft 365 end-to-end closed-browser create -> reschedule -> cancel
  {
    const account = {
      ...scope,
      connectionId: "ms-self-service",
      credentials: { provider: "microsoft", clientId: "ms-id", clientSecret: "ms-secret", refreshToken: "ms-rt" },
    }
    let local = { ...when, cancelled: false }
    let binding: { remoteId: string; baseline: Span; lastVersion: string } | null = null
    let remoteSpan: Span | null = null
    let version = 'W/"v1"'
    let tag = ""
    const writes: string[] = []
    const poll = calendarWorker({
      NODE_ENV: "test",
      LUMIERE_API_SERVER_URL: "https://gateway.test/",
      LUMIERE_WORK_BRIDGE_SECRET: "b".repeat(32),
      LUMIERE_CALENDAR_WORKER_SECRET: "w".repeat(32),
      LUMIERE_CALENDAR_CONNECTIONS: JSON.stringify([account]),
    }, async (input, init) => {
      const url = String(input)
      if (url === gateway) {
        const body = JSON.parse(String(init?.body))
        switch (body.action) {
          case "claim": return Response.json({ job: "j1", blocks: { 8: local } })
          case "pull": return Response.json({ enabled: true, bindings: binding ? { 8: binding } : {} })
          case "busy": return Response.json({ enabled: true })
          case "push": case "remove": return Response.json({ lease: "l1", local, binding })
          case "verify": return Response.json({ local })
          case "commit": binding = body.binding; return Response.json({ ok: true })
          case "finish": return Response.json({ ok: true })
          default: return Response.json({ ok: true })
        }
      }
      if (url.includes("/oauth2/v2.0/token")) return Response.json({ access_token: "ms-token" })
      if (url.includes("/calendarView")) return Response.json({ value: [] })
      if (init?.method === "GET" && (url.includes("$filter=") || url.includes("%24filter="))) {
        return Response.json({ value: remoteSpan ? [{ id: "ms-evt-1" }] : [] })
      }
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body))
        tag = body.transactionId
        remoteSpan = { start: body.start.dateTime + "Z", stop: body.end.dateTime + "Z" }
        writes.push("POST")
        return Response.json({ id: "ms-evt-1" })
      }
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body))
        remoteSpan = { start: body.start.dateTime + "Z", stop: body.end.dateTime + "Z" }
        version = 'W/"v2"'
        writes.push("PATCH")
        return Response.json({})
      }
      if (init?.method === "DELETE") {
        remoteSpan = null
        writes.push("DELETE")
        return new Response(null, { status: 204 })
      }
      if (!remoteSpan) return new Response(null, { status: 404 })
      return Response.json({
        id: "ms-evt-1",
        "@odata.etag": version,
        isCancelled: false,
        isOrganizer: true,
        isAllDay: false,
        sensitivity: "private",
        type: "singleInstance",
        recurrence: null,
        attendees: [],
        start: { dateTime: remoteSpan.start.slice(0, -1), timeZone: "UTC" },
        end: { dateTime: remoteSpan.stop.slice(0, -1), timeZone: "UTC" },
        singleValueExtendedProperties: [{
          id: "String {256c46e1-b505-4a46-86c7-015c28d3d5ca} Name LumiereManagedBlock",
          value: tag,
        }],
      })
    })
    assert.equal((await poll(undefined, clock)).ok, 1)
    local = { ...moved, cancelled: false }
    assert.equal((await poll(undefined, clock)).ok, 1)
    local = { ...moved, cancelled: true }
    assert.equal((await poll(undefined, clock)).ok, 1)
    assert.deepEqual(writes, ["POST", "PATCH", "DELETE"])
    assert.equal(binding, null)
  }

  // iCloud CalDAV end-to-end closed-browser create -> reschedule -> cancel
  {
    const calRoot = "https://p14-caldav.icloud.com/555123/calendars/home/"
    const account = {
      ...scope,
      connectionId: "icloud-self-service",
      credentials: {
        provider: "icloud",
        username: "ops@icloud.com",
        appPassword: makeAppPassword(),
        calendarUrl: calRoot,
        timeZone: "UTC",
      },
    }
    let local = { ...when, cancelled: false }
    let binding: { remoteId: string; baseline: Span; lastVersion: string } | null = null
    let icsBody: string | null = null
    let etag = '"etag-1"'
    const writes: string[] = []
    const poll = calendarWorker({
      NODE_ENV: "test",
      LUMIERE_API_SERVER_URL: "https://gateway.test/",
      LUMIERE_WORK_BRIDGE_SECRET: "b".repeat(32),
      LUMIERE_CALENDAR_WORKER_SECRET: "w".repeat(32),
      LUMIERE_CALENDAR_CONNECTIONS: JSON.stringify([account]),
    }, async (input, init) => {
      const url = String(input)
      if (url === gateway) {
        const body = JSON.parse(String(init?.body))
        switch (body.action) {
          case "claim": return Response.json({ job: "j2", blocks: { 8: local } })
          case "pull": return Response.json({ enabled: true, bindings: binding ? { 8: binding } : {} })
          case "busy": return Response.json({ enabled: true })
          case "push": case "remove": return Response.json({ lease: "l2", local, binding })
          case "verify": return Response.json({ local })
          case "commit": binding = body.binding; return Response.json({ ok: true })
          case "finish": return Response.json({ ok: true })
          default: return Response.json({ ok: true })
        }
      }
      if (init?.method === "REPORT") {
        return new Response('<D:multistatus xmlns:D="DAV:"/>', { status: 207 })
      }
      if (init?.method === "PUT") {
        icsBody = String(init.body)
        etag = writes.length ? '"etag-2"' : '"etag-1"'
        writes.push("PUT")
        return new Response(null, { status: 201 })
      }
      if (init?.method === "DELETE") {
        icsBody = null
        writes.push("DELETE")
        return new Response(null, { status: 204 })
      }
      if (!icsBody) return new Response(null, { status: 404 })
      return new Response(icsBody, { status: 200, headers: { etag } })
    })
    assert.equal((await poll(undefined, clock)).ok, 1)
    local = { ...moved, cancelled: false }
    assert.equal((await poll(undefined, clock)).ok, 1)
    local = { ...moved, cancelled: true }
    assert.equal((await poll(undefined, clock)).ok, 1)
    assert.deepEqual(writes, ["PUT", "PUT", "DELETE"])
    assert.equal(binding, null)
  }
})

test("manual ICS import and export remain fully operational when all cloud connectors are disconnected", async () => {
  const store = new CalendarConnectorStore(key)
  assert.equal(store.listConnections(scope).length, 0)

  const now = new Date("2030-07-01T10:00:00.000Z")
  const ics = calendarEventIcs(
    {
      id: "901",
      name: "Manual close review",
      start: "2030-07-05T09:00:00.000Z",
      stop: "2030-07-05T10:00:00.000Z",
      state: "confirmed",
      privacy: "public",
      recurrency: false,
    },
    7,
    "UTC",
    now,
  )
  assert.ok(ics && ics.includes("BEGIN:VEVENT"))
  const preview = await previewCalendarFile(ics, "UTC")
  assert.equal(preview?.events.length, 1)
  assert.equal(preview?.events[0].name, "Manual close review")

  // Merge range helper produces deterministic union envelope for simultaneous edits.
  const merged = suggestMergedRange(
    { start: "2030-07-05T09:00:00.000Z", stop: "2030-07-05T10:00:00.000Z" },
    { start: "2030-07-05T09:30:00.000Z", stop: "2030-07-05T10:30:00.000Z" },
  )
  assert.deepEqual(merged, {
    start: "2030-07-05T09:00:00.000Z",
    stop: "2030-07-05T10:30:00.000Z",
  })
})
