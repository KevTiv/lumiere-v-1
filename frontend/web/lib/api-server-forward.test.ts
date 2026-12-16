import assert from "node:assert/strict"
import { describe, it, beforeEach, afterEach } from "node:test"

import { NextRequest } from "next/server"
import { apiUrl } from "./api-url"
import { forwardToApiServerRequired, resolveApiServerBaseUrl } from "../lib/api-server-forward"

function setEnvVar(key: "LUMIERE_API_SERVER_URL" | "NODE_ENV", value: string | undefined) {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, key)
    return
  }
  Object.defineProperty(process.env, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  })
}

describe("resolveApiServerBaseUrl", () => {
  const originalUrl = process.env.LUMIERE_API_SERVER_URL
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    setEnvVar("LUMIERE_API_SERVER_URL", undefined)
    setEnvVar("NODE_ENV", undefined)
  })

  afterEach(() => {
    setEnvVar("LUMIERE_API_SERVER_URL", originalUrl)
    setEnvVar("NODE_ENV", originalNodeEnv)
  })

  it("returns null when forwarding is explicitly disabled", () => {
    process.env.LUMIERE_API_SERVER_URL = "off"
    assert.equal(resolveApiServerBaseUrl(), null)
  })

  it("returns trimmed base URL without trailing slash", () => {
    process.env.LUMIERE_API_SERVER_URL = "http://127.0.0.1:8082/"
    assert.equal(resolveApiServerBaseUrl(), "http://127.0.0.1:8082")
  })

  it("defaults to local api-server in development", () => {
    setEnvVar("NODE_ENV", "development")
    assert.equal(resolveApiServerBaseUrl(), "http://127.0.0.1:8082")
  })

  it("returns null in production when unset", () => {
    setEnvVar("NODE_ENV", "production")
    assert.equal(resolveApiServerBaseUrl(), null)
  })
})

it("forwarding a private query keeps its URL out of debug logs and transport errors", async t => {
  const original = {
    LUMIERE_API_SERVER_URL: process.env.LUMIERE_API_SERVER_URL,
    LUMIERE_DEBUG_API_FORWARD: process.env.LUMIERE_DEBUG_API_FORWARD,
    WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.LUMIERE_API_SERVER_URL = "http://local-api.invalid"
  process.env.LUMIERE_DEBUG_API_FORWARD = "1"
  delete process.env.WORKOS_CLIENT_ID
  const marker = "synthetic-private-ledger-query"
  const log = t.mock.method(console, "info", () => undefined)
  const transport = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    throw new Error(String(input))
  })
  const response = await forwardToApiServerRequired(new NextRequest(`http://web.invalid/api/guides?q=${marker}`))
  assert.equal(transport.mock.calls[0]?.arguments[0], `http://local-api.invalid/v1/guides?q=${marker}`)
  assert.equal(response.status, 502)
  assert.ok(!(await response.text()).includes(marker))
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["[lumiere:api-forward]", "GET"]])
})

describe("authoritative draft readback gateway URL", () => {
  const directGateway = process.env.NEXT_PUBLIC_API_GATEWAY_URL
  afterEach(() => {
    if (directGateway === undefined)
      delete process.env.NEXT_PUBLIC_API_GATEWAY_URL
    else process.env.NEXT_PUBLIC_API_GATEWAY_URL = directGateway
  })

  it("forwards the reviewed draft and dashboard endpoints without redirecting other reports", () => {
    const paths = [
      "/api/authoritative-search/proposals?companyId=7&label=P-17",
      "/api/inventory/reviewed-stock-drafts/9/65f9ec6e-1fe1-4fdb-a72a-fa4b0d1cb4fc?organizationId=12",
      "/api/reports/dashboards/9/8/publish",
    ]
    delete process.env.NEXT_PUBLIC_API_GATEWAY_URL
    for (const path of paths) assert.equal(apiUrl(path), path)
    process.env.NEXT_PUBLIC_API_GATEWAY_URL = "https://api.example.test/"
    for (const path of paths) assert.equal(apiUrl(path), "https://api.example.test/v1" + path.slice(4))
    assert.equal(apiUrl("/api/reports/catalog"), "/api/reports/catalog")
  })

  it("preserves the registered exact-resource path through direct Rust gateway mode", () => {
    process.env.NEXT_PUBLIC_API_GATEWAY_URL = "https://api.example.test/"
    assert.equal(
      apiUrl("/api/authoritative/ai-action-drafts/41?companyId=3"),
      "https://api.example.test/v1/authoritative/ai-action-drafts/41?companyId=3",
    )
    assert.equal(apiUrl("/api/ai/rag"), "/api/ai/rag")
  })

  it("keeps exact readback same-origin when the web BFF owns forwarding", () => {
    delete process.env.NEXT_PUBLIC_API_GATEWAY_URL
    assert.equal(
      apiUrl("/api/authoritative/ai-action-drafts/41?companyId=3"),
      "/api/authoritative/ai-action-drafts/41?companyId=3",
    )
  })
})

it("only forwards narrowing scope preconditions to approved routes", async t => {
  const previous = process.env.LUMIERE_API_SERVER_URL
  const client = process.env.WORKOS_CLIENT_ID
  t.after(() => {
    setEnvVar("LUMIERE_API_SERVER_URL", previous)
    if (client === undefined) delete process.env.WORKOS_CLIENT_ID
    else process.env.WORKOS_CLIENT_ID = client
  })
  process.env.LUMIERE_API_SERVER_URL = "http://local-api.invalid"
  delete process.env.WORKOS_CLIENT_ID
  const headers = {
    "x-lumiere-expected-actor": "abc",
    "x-lumiere-organization-id": "123",
    "x-lumiere-actor-identity": "forged",
  }
  const sent: Headers[] = []
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Headers(init?.headers))
    return new Response("[]")
  })
  const review = "reports/expense_posting_review_v1/symbolic"
  const approved = ["operations/erp.create_warehouse_sync_intent", "operations/erp.apply_warehouse_sync_intent",
    "offline/warehouse/receipts?deviceId=dev", "offline/warehouse/reviews?companyId=5",
    review + "/preview", review + "/pdf",
    ...["list", "decline", "prepare", "confirm"].map(action => review + "/proposals/" + action),
    ...["list", "endpoint", "activation", "grant"].map(action => review + "/consent/" + action)]
  for (const path of [...approved, review + "/other", review + "/proposals/other", review + "/consent/other", "reports/other/symbolic/preview", "guides"]) {
    const response = await forwardToApiServerRequired(new NextRequest("http://web.invalid/api/" + path, {
      method: path.startsWith("operations/") || path.startsWith("reports/") ? "POST" : "GET",
      headers,
    }))
    assert.equal(response.status, 200)
    const actual = sent.at(-1)!
    assert.equal(actual.get("x-lumiere-actor-identity"), null)
    assert.equal(actual.get("x-lumiere-expected-actor"), approved.includes(path) ? "abc" : null)
    assert.equal(actual.get("x-lumiere-organization-id"), approved.includes(path) ? "123" : null)
    if (approved.includes(path) && path.startsWith("reports/")) {
      assert.equal(response.headers.get("cache-control"), "private, no-store")
    }
  }
})
