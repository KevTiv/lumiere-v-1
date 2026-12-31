import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { createHmac } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import test from "node:test"
import { FacebookAdsApi } from "facebook-nodejs-business-sdk"
import { toCreateWhatsAppBusinessAccountParams } from "@lumiere/erp-shared/settings-create-params"
import { activeGroups, authorizedAccounts, groupPage, metaFailure, reportLink, verifiedReportNumber, whatsappSendEnabled } from "./meta-whatsapp"

const scope = { organizationId: "7", companyId: "2" }
const account = { accountId: "3", businessAccountId: "123", phoneNumberId: "900719925474099300001" }
const binding = { ...scope, accounts: [account] }

test("sending is on only for the values the API also accepts", () => {
  assert.deepEqual(["1", "true", "0", "false", "", "yes"].map(value => whatsappSendEnabled(value)), [true, true, false, false, false, false])
})

test("account settings preserve a selected company and never silently broaden invalid IDs", () => {
  const values = {
    ...account, phoneNumber: "+250700000000", credentialsReference: "secret:wa",
    name: "Store", displayName: "Store", webhookSecretReference: "secret:webhook",
  }
  assert.equal(toCreateWhatsAppBusinessAccountParams(values)?.companyId, undefined)
  assert.equal(toCreateWhatsAppBusinessAccountParams({ ...values, companyId: "9007199254740993" })?.companyId, 9007199254740993n)
  for (const companyId of ["bad", "0", "1.5", 9007199254740994]) {
    assert.equal(toCreateWhatsAppBusinessAccountParams({ ...values, companyId }), null)
  }
})

test("discovery rejects other companies, duplicate bindings and untrusted Graph paths", async () => {
  assert.deepEqual(authorizedAccounts(binding, scope), [account])
  for (const update of [{ organizationId: "8" }, { companyId: "3" }, { accounts: [account, account] },
    { accounts: [{ ...account, phoneNumberId: "../other" }] }]) {
    assert.throws(() => authorizedAccounts({ ...binding, ...update }, scope))
  }
  const api = { call: async () => assert.fail("unexpected provider request") }
  await assert.rejects(activeGroups(api, "../other"))
  await assert.rejects(activeGroups(api, account.phoneNumberId, "https://graph.invalid"))
})

test("group pages preserve IDs, reject malformed results and omit credentials and participant data", () => {
  assert.deepEqual(groupPage({ data: { groups: [] } }), { groups: [], after: null })
  assert.throws(() => groupPage({ data: {} }))
  assert.throws(() => groupPage({ data: [], paging: { next: "token" } }))
  assert.throws(() => groupPage({ data: [{ id: 45, subject: "Store" }] }))
  assert.equal(metaFailure({ response: { code: 131215 } }), "ineligible")
  assert.equal(metaFailure({ response: { code: 190 } }), "credentials")
  assert.equal(metaFailure({ status: 403 }), "permissions")
  assert.equal(metaFailure({ status: 429 }), "rate_limited")
})

test("group route uses the official SDK with a scoped token and revalidates the binding before release", async t => {
  // Next provides this marker at build time. Keep real credential and SDK imports for this test.
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === "server-only"
      ? { url: "data:text/javascript,export{}", shortCircuit: true }
      : next(specifier, context)
  } })
  const { GET } = await import("../app/api/messaging/whatsapp/groups/route").finally(() => hooks.deregister())
  const tokenKey = "LUMIERE_WHATSAPP_META_TOKEN_" + account.phoneNumberId
  const env = { LUMIERE_API_SERVER_URL: "https://api.test", LUMIERE_WORK_BRIDGE_SECRET: "", [tokenKey]: "test-meta-token" }
  for (const [key, value] of Object.entries(env)) {
    const saved = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
  }
  let allowed = true
  const auth = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://api.test/v1/messaging/whatsapp/accounts?organizationId=7&companyId=2")
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer user-session")
    return Response.json(allowed ? binding : { ...scope, accounts: [] })
  })
  let mode = "ok"
  const sdk = t.mock.method(FacebookAdsApi.prototype, "call", async function (this: { accessToken: string }, method: string, path: string[], params: object) {
    assert.equal(this.accessToken, "test-meta-token")
    assert.equal(method, "GET")
    assert.deepEqual(path, [account.phoneNumberId, "groups"])
    assert.deepEqual(params, { limit: 50, after: "cursor1" })
    if (mode === "revoke") allowed = false
    if (mode === "error") throw { url: "sensitive", response: { code: 131215, message: "private" } }
    return {
      data: { groups: [{ id: "opaque", subject: "Store", participants: ["hidden"] }] },
      paging: { next: "https://example.test?access_token=sensitive", cursors: { after: "cursor2" } },
    }
  })
  const read = (id = "3") => GET(new Request("https://web.test/api/messaging/whatsapp/groups?organizationId=7&companyId=2&accountId=" + id + "&after=cursor1&phoneNumberId=99", {
    headers: { authorization: "Bearer user-session" },
  }))
  assert.equal((await read("4")).status, 403)
  assert.equal(sdk.mock.callCount(), 0)
  const success = await read()
  assert.equal(success.status, 200)
  assert.match(success.headers.get("cache-control") ?? "", /no-store/)
  assert.deepEqual(await success.json(), { groups: [{ id: "opaque", subject: "Store" }], after: "cursor2" })
  assert.equal(auth.mock.callCount(), 3)
  process.env.LUMIERE_WORK_BRIDGE_SECRET = "g".repeat(32)
  const { groups: [group] } = await (await read()).json()
  const signed = JSON.stringify(["meta-group-v1", "7", "2", "3", "123", account.phoneNumberId, "opaque", "Store", String(group.expiresAt)])
  assert.equal(group.proof, createHmac("sha256", "g".repeat(32)).update(signed).digest("hex"))
  assert.ok(group.expiresAt > Math.floor(Date.now() / 1000))
  mode = "error"
  assert.deepEqual(await (await read()).json(), { error: "ineligible" })
  mode = "revoke"
  assert.equal((await read()).status, 403)
})

test("the public reporting link uses the exact verified WABA number and an empty POS template", async () => {
  const { suggestedCashCount } = await import("../app/(modules)/pos/pos-cash-review")
  const number = { id: account.phoneNumberId, display_phone_number: "+250 700-000-000", code_verification_status: "VERIFIED" }
  const api = { call: async (method: string, path: string[], params: Record<string, string | number>) => {
    assert.equal(method, "GET")
    assert.deepEqual(path, [account.businessAccountId, "phone_numbers"])
    assert.equal(params.fields, "id,display_phone_number,code_verification_status")
    if (!params.after) return {
      data: [{ ...number, id: "345", display_phone_number: "250999999999" }],
      paging: { next: "https://example.test/secret", cursors: { after: "page2" } },
    }
    assert.equal(params.after, "page2")
    return { data: [number] }
  } }
  const { digits } = await verifiedReportNumber(api, account)
  const link = new URL(reportLink(digits))
  assert.equal(link.origin, "https://wa.me")
  assert.equal(link.pathname, "/250700000000")
  assert.deepEqual([...link.searchParams.keys()], ["text"])
  const template = link.searchParams.get("text")!
  assert.equal(template, "Store [name], till [ID], [YYYY-MM-DD], counted cash [currency] [amount]")
  const currency = { code: "RWF", decimals: 0 }
  assert.equal(suggestedCashCount(template, currency), null)
  const completed = template.replace("[name]", "Central").replace("[ID]", "2")
    .replace("[YYYY-MM-DD]", "2026-05-14").replace("[currency]", "RWF").replace("[amount]", "485,000")
  assert.equal(suggestedCashCount(completed, currency), "485000")
  for (const data of [[number, number], [{ ...number, id: "845" }], [{ ...number, code_verification_status: "PENDING" }],
    [{ ...number, display_phone_number: "250700000000?text=secret" }], []]) {
    await assert.rejects(verifiedReportNumber({ call: async () => ({ data }) }, account))
  }
  for (const invalid of ["0123456789", "2/unsafe", undefined, 250700000000])
    assert.throws(() => reportLink(invalid))
})

test("the installed SDK isolates concurrent numbers and sends only Graph reads", async t => {
  const calls: { method: string | undefined; url: URL }[] = []
  const fixture = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost")
    calls.push({ method: request.method, url })
    response.setHeader("Content-Type", "application/json")
    if (url.pathname.endsWith("/groups")) {
      response.end(JSON.stringify({ data: { groups: [{ id: "id1", subject: "Managers" }] } }))
    } else {
      response.end(JSON.stringify({ data: [{
        id: account.phoneNumberId, display_phone_number: "+250 700 000 000", code_verification_status: "VERIFIED",
      }] }))
    }
  })
  fixture.listen(0, "127.0.0.1")
  await once(fixture, "listening")
  t.after(() => { fixture.close() })
  const address = fixture.address()
  assert.ok(address && typeof address === "object")
  t.mock.getter(FacebookAdsApi, "GRAPH", () => "http://127.0.0.1:" + address.port)
  const [groups, number] = await Promise.all([
    activeGroups(new FacebookAdsApi("first", "en_US", false), "456", "a+/="),
    verifiedReportNumber(new FacebookAdsApi("second", "en_US", false), account),
  ])
  assert.equal(groups.groups[0]?.subject, "Managers")
  assert.equal(number.digits, "250700000000")
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.method === "GET"))
  const params = new Map(calls.map(call => [call.url.pathname, call.url.searchParams]))
  assert.equal(params.get("/v27.0/456/groups")?.get("access_token"), "first")
  assert.equal(params.get("/v27.0/456/groups")?.get("after"), "a+/=")
  assert.equal(params.get("/v27.0/123/phone_numbers")?.get("access_token"), "second")
})

test("official SDK dispatch requires review, a fresh claim, a current session and an exact source", async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === "server-only"
      ? { url: "data:text/javascript,export{}", shortCircuit: true }
      : next(specifier, context)
  } })
  const { POST } = await import("../app/api/messaging/whatsapp/reply/route").finally(() => hooks.deregister())
  const secret = "s".repeat(32)
  const token = "server-token"
  const env = {
    WORKOS_CLIENT_ID: "", LUMIERE_WORK_BRIDGE_SECRET: secret, LUMIERE_API_SERVER_URL: "https://api.test",
    LUMIERE_WHATSAPP_SEND_ENABLED: "false", LUMIERE_WHATSAPP_META_TOKEN_812: token,
  }
  for (const [k, v] of Object.entries(env)) {
    const saved = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (saved === undefined) delete process.env[k]
      else process.env[k] = saved
    })
  }
  const effect = "c".repeat(64)
  const web = "https://web.test"
  const call = (data: object, origin = web) => POST(new Request(web + "/api/messaging/whatsapp/reply", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer user", origin },
    body: JSON.stringify({ ...scope, ...data }),
  }))
  const direct = { messageId: "8", action: "send", body: "Count received", effect }
  const group = { accountId: "3", groupId: "g1", sourceMessageId: "wamid.example", body: direct.body, action: "send", effect }
  const create = { accountId: "3", subject: "Managers", action: "send", effect }
  let mode = "ok"
  let status = "missing"
  const settled: unknown[] = []
  const bridge = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.test/v1/messaging/whatsapp/outbound")
    const headers = new Headers(init.headers)
    assert.equal(headers.get("authorization"), "Bearer user")
    assert.equal(headers.get("x-lumiere-work-bridge"), secret)
    const request = JSON.parse(String(init.body))
    const kind = request.subject ? "create_group" : request.groupId ? "group" : "individual"
    const target = { effect, kind, phoneNumberId: "812" }
    if (request.action === "preview") return Response.json({ ...target, label: "Manager", status })
    if (request.action === "claim") {
      if (mode === "revoked") return Response.json({}, { status: 403 })
      if (status !== "missing") return Response.json({ status, effect })
      status = "uncertain"
      return Response.json({ ...target, status: "claimed", to: request.groupId ?? "250777000000",
        source: "wamid.example", body: request.body ?? request.subject })
    }
    if (request.action === "settle") {
      settled.push(request.providerId)
      status = request.failed ? "failed" : "accepted"
    }
    return Response.json({ status, effect })
  })
  const sent: { path: string[]; payload: object }[] = []
  t.mock.method(FacebookAdsApi.prototype, "call", async function (this: { accessToken: string }, method: string, path: string[], payload: object) {
    assert.equal(method, "POST")
    assert.equal(this.accessToken, token)
    sent.push({ path, payload })
    if (mode === "timeout") throw new Error("sensitive provider URL")
    if (mode === "rejection") throw { status: 400, response: { code: 131215, message: "private" } }
    if (mode === "async-create") return { request_id: "created-later" }
    return path[1] === "groups" ? { id: "created", invite_link: "https://chat.whatsapp.com/abc" } : { messages: [{ id: "wamid.confirmed" }] }
  })
  const local = (origin: string, value: string) => POST(new Request("http://localhost:3000/api/messaging/whatsapp/reply", {
    method: "POST",
    headers: { host: "127.0.0.1:3000", origin, "content-type": "application/json", authorization: "Bearer user" },
    body: value,
  }))
  const json = JSON.stringify({ ...direct, organizationId: "7", companyId: "2" })
  assert.equal((await local("http://localhost:3000", json)).status, 403)
  assert.equal((await local("http://127.0.0.1:3000", json)).status, 503)
  assert.equal((await local("http://127.0.0.1:3000", json + " ".repeat(16384))).status, 400)
  assert.equal((await call(direct)).status, 503)
  process.env.LUMIERE_WHATSAPP_SEND_ENABLED = "true"
  assert.equal((await call(direct, "https://other.test")).status, 403)
  assert.equal((await call({ ...direct, to: "other" })).status, 400)
  assert.equal(bridge.mock.callCount(), 0)
  assert.equal((await call({ ...direct, action: "preview" })).status, 200)
  assert.equal((await call({ ...direct, effect: "b".repeat(64) })).status, 409)
  mode = "revoked"
  await call(direct)
  assert.equal(sent.length, 0)
  mode = "ok"
  const result = await call(direct)
  assert.deepEqual(await result.json(), { status: "accepted", effect })
  assert.deepEqual(settled, ["wamid.confirmed"])
  assert.deepEqual(sent[0], { path: ["812", "messages"], payload: {
    messaging_product: "whatsapp", recipient_type: "individual", to: "250777000000",
    context: { message_id: "wamid.example" }, type: "text", text: { body: direct.body, preview_url: false },
  } })
  await call(direct)
  assert.equal(sent.length, 1)
  status = "missing"
  mode = "timeout"
  assert.deepEqual(await (await call(group)).json(), { effect, status: "uncertain" })
  await call(group)
  assert.equal(sent.length, 2)
  assert.equal((sent[1]!.payload as { recipient_type: string }).recipient_type, "group")
  status = "missing"
  mode = "rejection"
  assert.deepEqual(await (await call(group)).json(), { effect, status: "failed" })
  status = "missing"
  mode = "ok"
  assert.deepEqual(await (await call(create)).json(), { effect, status: "accepted", invite: "https://chat.whatsapp.com/abc" })
  status = "missing"
  mode = "async-create"
  assert.deepEqual(await (await call(create)).json(), { effect, status: "accepted" })
  assert.equal(settled.at(-1), "created-later")
  assert.deepEqual(sent.at(-1), { path: ["812", "groups"], payload: {
    messaging_product: "whatsapp", subject: "Managers", join_approval_mode: "approval_required",
  } })
})

test("join approvals bind the current grant and pending identity and never resend a claim", async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === "server-only"
      ? { url: "data:text/javascript,export{}", shortCircuit: true }
      : next(specifier, context)
  } })
  const { POST } = await import("../app/api/messaging/whatsapp/members/route").finally(() => hooks.deregister())
  const secret = "m".repeat(32)
  for (const [k, v] of Object.entries({
    WORKOS_CLIENT_ID: "", LUMIERE_WORK_BRIDGE_SECRET: secret, LUMIERE_API_SERVER_URL: "https://api.test",
    LUMIERE_WHATSAPP_SEND_ENABLED: "true", LUMIERE_WHATSAPP_META_TOKEN_812: "group-token",
  })) {
    const saved = process.env[k]
    process.env[k] = v
    t.after(() => { if (saved === undefined) delete process.env[k]; else process.env[k] = saved })
  }
  const command = (action: string, extra = {}) => POST(new Request("https://web.test/api/messaging/whatsapp/members", {
    method: "POST", headers: { authorization: "Bearer user", origin: "https://web.test", "content-type": "application/json" },
    body: JSON.stringify({ ...scope, accountId: "3", grantId: "5", groupId: "g1", action, ...extra }),
  }))
  let granted = false
  let claimed = false
  let applicant = "USER.1"
  const claims: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.test/v1/messaging/whatsapp/group-access?organizationId=7&companyId=2&accountId=3&grantId=5")
    assert.equal(new Headers(init.headers).get("x-lumiere-work-bridge"), secret)
    const body = JSON.parse(String(init.body))
    assert.equal(body.groupId, "g1")
    if (!granted) return new Response(null, { status: 403 })
    const fresh = !!body.requestHash && !claimed
    if (body.requestHash) {
      assert.match(body.requestHash, /^[a-f0-9]{64}$/)
      claims.push(body.requestHash)
      claimed = true
    }
    return Response.json({ phoneNumberId: "812", claimed: fresh })
  })
  let approvals = 0
  const sdk = t.mock.method(FacebookAdsApi.prototype, "call", async function (this: { accessToken: string }, method: string, path: string[], payload: object) {
    assert.equal(this.accessToken, "group-token")
    assert.equal(path[0], "g1")
    if (path[1] === "invite_link") return { invite_link: "https://chat.whatsapp.com/abc" }
    assert.equal(path[1], "join_requests")
    if (method === "GET") return { data: [{ join_request_id: "private", wa_id: "250700000000", user_id: applicant }] }
    approvals++
    assert.deepEqual(payload, { messaging_product: "whatsapp", join_requests: ["private"] })
    return { request_id: "operation" }
  })
  assert.equal((await command("invite", { groupId: "../other" })).status, 400)
  assert.equal((await command("invite")).status, 503)
  assert.equal(sdk.mock.callCount(), 0)
  granted = true
  assert.deepEqual(await (await command("invite")).json(), { invite: "https://chat.whatsapp.com/abc" })
  const page = await (await command("requests")).json()
  const proof = page.requests[0].proof
  assert.match(proof, /^[a-f0-9]{64}$/)
  assert.deepEqual(page, { requests: [{ proof, label: "USER.1" }], more: false })
  applicant = "USER.2"
  assert.equal((await command("approve", { proof })).status, 409)
  assert.equal(claims.length, 0)
  applicant = "USER.1"
  assert.deepEqual(await (await command("approve", { proof })).json(), { status: "accepted" })
  assert.deepEqual(await (await command("approve", { proof })).json(), { status: "uncertain" })
  assert.equal(approvals, 1)
  assert.equal(claims[0], claims[1])
})
