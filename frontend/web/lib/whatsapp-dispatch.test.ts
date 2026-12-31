import assert from "node:assert/strict"
import { test } from "node:test"
import {
  canReviewWhatsApp,
  connectWhatsApp,
  matchesWhatsAppReview,
  reminderTemplateParameters,
  whatsappReviewSchema,
  renderWhatsAppTemplate,
  whatsappOptionsSchema,
  whatsappRequest,
  whatsappSendSchema,
  whatsappStatusSchema,
} from "./whatsapp-dispatch"

const options = () =>
  whatsappOptionsSchema.parse({
    messageId: "4",
    body: "Invoice INV-1",
    senderName: "Test merchant",
    recipient: "***3456",
    replyWindowOpen: true,
    optedOut: false,
    quietHoursAllow: true,
    templates: [],
    transport: { state: "not_attempted", providerAccepted: false },
    dailyLimit: 20,
  })

test("template variables are literal text, not nested template instructions", () => {
  assert.equal(renderWhatsAppTemplate("Hello {{1}}: {{2}}", ["{{2}}", "42"]), "Hello {{2}}: 42")
  assert.equal(renderWhatsAppTemplate("Invoice {{1}}", ["INV-1"]), "Invoice INV-1")
  assert.equal(renderWhatsAppTemplate("{{0}}", ["bad"]), null)
  assert.equal(renderWhatsAppTemplate("{{2}}", ["missing"]), null)
  assert.equal(renderWhatsAppTemplate("{{1}}", ["💡".repeat(1100)]), null)
})

test("known attempts, STOP and quiet hours block another review", () => {
  const value = options()
  assert.equal(canReviewWhatsApp(value), true)
  for (const state of ["attempted", "accepted", "unknown", "rejected", "prepared"] as const) {
    assert.equal(
      canReviewWhatsApp({ ...value, transport: { state, providerAccepted: false } }),
      false,
    )
  }
  assert.equal(
    canReviewWhatsApp({ ...value, transport: { state: "not_attempted", providerAccepted: true } }),
    false,
  )
  assert.equal(canReviewWhatsApp({ ...value, optedOut: true }), false)
  assert.equal(canReviewWhatsApp({ ...value, quietHoursAllow: false }), false)
})

test("the preview must match the queued message, sender and recipient", () => {
  const value = options()
  const review = whatsappReviewSchema.parse({
    ...value,
    reviewId: "a".repeat(64),
    expiresInSeconds: 600,
  })
  assert.equal(matchesWhatsAppReview(value, review), true)
  for (const key of ["messageId", "recipient", "senderName", "body"] as const) {
    assert.equal(matchesWhatsAppReview(value, { ...review, [key]: "different" }), false)
  }
  for (const expiresInSeconds of [0, -1, 601]) {
    assert.equal(whatsappReviewSchema.safeParse({ ...review, expiresInSeconds }).success, false)
  }
})

test("transport acceptance and actual recipient delivery remain distinct", () => {
  const status = whatsappStatusSchema.parse({
    messageId: "4",
    deliveryState: "queued",
    transport: { state: "accepted", providerAccepted: true },
  })
  assert.equal(status.deliveryState, "queued")
  assert.equal(status.transport.state, "accepted")
  assert.equal(
    whatsappSendSchema.safeParse({
      state: "delivered",
      messageId: "4",
      canAutomaticallyRetry: false,
    }).success,
    false,
  )
  assert.equal(
    whatsappSendSchema.safeParse({ state: "unknown", messageId: "4", canAutomaticallyRetry: true })
      .success,
    false,
  )
})

test("connecting an account reports every gap and never claims sending is ready early", async (context) => {
  const gap = (message: string) => ({ code: "x", message })
  let reply = { accountId: "4", connected: false, missing: [gap("Turn on Messaging."), gap("Not enrolled.")], sendingReady: false, sendingMissing: [gap("Sending is off.")] }
  const calls: unknown[] = []
  context.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push([url, init.method, init.body])
    return new Response(JSON.stringify(reply), { status: 200 })
  })
  await assert.rejects(() => connectWhatsApp("4", "3"), /Turn on Messaging\. Not enrolled\./)
  reply = { ...reply, connected: true, missing: [] }
  assert.match(await connectWhatsApp("4", "3"), /can receive messages\. Before sending: Sending is off\./)
  reply = { ...reply, sendingReady: true, sendingMissing: [] }
  assert.match(await connectWhatsApp("4", "3"), /receive and send/)
  assert.deepEqual(calls[0], ["/api/whatsapp/accounts/4/connect", "POST", '{"companyId":"3"}'])
})

test("a lost send response is not retried by the transport helper", async (context) => {
  let calls = 0
  context.mock.method(globalThis, "fetch", async () => {
    calls += 1
    throw new TypeError("network lost after request")
  })
  await assert.rejects(
    () =>
      whatsappRequest("/api/whatsapp/messages/4/dispatch", whatsappSendSchema, {
        method: "POST",
        body: JSON.stringify({ companyId: "3", reviewId: "a".repeat(64) }),
      }),
    /network lost/,
  )
  assert.equal(calls, 1)
})

test("HTTP denial is surfaced and cannot be parsed as a successful send", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "consent revoked" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
  )
  await assert.rejects(
    () => whatsappRequest("/api/whatsapp/messages/4/dispatch", whatsappSendSchema),
    /consent revoked/,
  )
})


test("review reminders can only use a template that renders the exact signed-in review link", () => {
  const link = "https://erp.example/warehouse?tab=cycle-counts&reviewIntent=3&reviewCompany=7"
  const body = `Sign in to review at ${link}`
  const template = { parameterCount: 1, body: "Sign in to review at {{1}}" }
  assert.deepEqual(reminderTemplateParameters(template, body), [link])
  assert.deepEqual(reminderTemplateParameters({ parameterCount: 0, body }, body), [])
  assert.equal(reminderTemplateParameters({ ...template, parameterCount: 2 }, body), null)
  assert.equal(reminderTemplateParameters({ ...template, body: "Reply YES at {{1}}" }, body), null)
  assert.equal(reminderTemplateParameters(template, body.replace("https:", "http:")), null)
})
