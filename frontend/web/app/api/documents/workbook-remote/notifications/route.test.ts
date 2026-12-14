import assert from "node:assert/strict"
import test from "node:test"
import { POST } from "./route"

test("the public callback forwards only Drive signal headers to the fixed API route", async (t) => {
  const original = process.env.LUMIERE_API_SERVER_URL
  process.env.LUMIERE_API_SERVER_URL = "http://api.test"
  t.after(() => {
    if (original === undefined) delete process.env.LUMIERE_API_SERVER_URL
    else process.env.LUMIERE_API_SERVER_URL = original
  })
  const fetcher = t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    assert.equal(input, "http://api.test/v1/documents/workbook-remote/notifications")
    assert.equal(init?.method, "POST")
    assert.equal(init?.redirect, "manual")
    assert.equal(init?.body, undefined)
    const forwarded = new Headers(init?.headers)
    assert.equal(forwarded.get("x-goog-channel-id"), "test-channel")
    assert.equal(forwarded.get("x-goog-channel-token"), "test-token")
    assert.equal(forwarded.get("x-goog-resource-id"), "test-resource")
    assert.equal(forwarded.get("x-goog-resource-state"), "update")
    assert.equal(forwarded.get("x-goog-message-number"), "5")
    assert.equal(forwarded.get("cookie"), null)
    assert.equal(forwarded.get("authorization"), null)
    assert.equal(forwarded.get("x-goog-resource-uri"), null)
    return new Response(null, { status: 204 })
  })

  const response = await POST(new Request("https://workbook.example.com/api/documents/workbook-remote/notifications", {
    method: "POST",
    headers: {
      "x-goog-channel-id": "test-channel",
      "x-goog-channel-token": "test-token",
      "x-goog-resource-id": "test-resource",
      "x-goog-resource-state": "update",
      "x-goog-message-number": "5",
      "x-goog-resource-uri": "https://ignored.example.com",
      cookie: "test=ignored",
      authorization: "Bearer ignored",
    },
    body: "ignored",
  }))
  assert.equal(fetcher.mock.callCount(), 1)
  assert.equal(response.status, 204)
})
