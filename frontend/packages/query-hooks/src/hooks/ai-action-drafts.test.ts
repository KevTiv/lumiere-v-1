import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { HttpResponseError } from "@lumiere/api-client/response-error"

import {
  aiActionDraftRowToPayload,
  exactAiActionDraftPayload,
  fetchAiActionDraftPayload,
  fetchAiActionDraftInboxRows,
  normalizeGatewayActionDraftResponse,
  resolvePersistedActionDrafts,
  type GatewayActionDraft,
} from "./ai-action-drafts"

function draft(draftId: number, reducerName = "create_task"): GatewayActionDraft {
  return {
    draftId,
    reducerName,
    paramsJson: { companyId: 3, name: `Draft ${draftId}` },
    confidence: 0.9,
    warnings: [],
    summary: `Draft ${draftId}`,
    elevated: false,
  }
}

test("keeps concurrent same-reducer drafts bound to their server ids", () => {
  const persisted = resolvePersistedActionDrafts([draft(41), draft(42)])

  assert.deepEqual(
    persisted.map(({ draftId, gateway }) => [draftId, gateway.summary]),
    [
      [41, "Draft 41"],
      [42, "Draft 42"],
    ],
  )
})

test("normalizes snake-case gateway wire fields once at the HTTP boundary", () => {
  const response = normalizeGatewayActionDraftResponse({
    drafts: [{
      draft_id: 41,
      reducer_name: "create_task",
      params_json: {
        company_id: 3,
        order_lines: [{ product_id: 7, unit_price: 19 }],
        name: "Draft 41",
      },
      confidence: 0.9,
      warnings: [],
      summary: "Draft 41",
      elevated: false,
    }],
  })

  assert.deepEqual(response, {
    drafts: [{
      draftId: 41,
      reducerName: "create_task",
      paramsJson: {
        companyId: 3,
        orderLines: [{ productId: 7, unitPrice: 19 }],
        name: "Draft 41",
      },
      confidence: 0.9,
      warnings: [],
      summary: "Draft 41",
      elevated: false,
    }],
  })
})

test("keeps SpacetimeDB row properties camel-case and normalizes stored reducer params", () => {
  const payload = aiActionDraftRowToPayload({
    id: 41,
    organizationId: 1,
    companyId: 3,
    reducerName: "create_sale_order",
    paramsJson: JSON.stringify({ customer_id: 9, order_lines: [{ product_id: 7 }] }),
    warningsJson: "[]",
  })

  assert.equal(payload.reducerName, "create_sale_order")
  assert.equal(payload.companyId, 3)
  assert.deepEqual(payload.paramsJson, {
    customerId: 9,
    orderLines: [{ productId: 7 }],
  })
})

test("replayed server response resolves the same stable draft id", () => {
  const response = [draft(41)]

  assert.equal(resolvePersistedActionDrafts(response)[0]?.draftId, 41)
  assert.equal(resolvePersistedActionDrafts(response)[0]?.draftId, 41)
})

test("rejects a missing stable effect instead of searching pending rows", () => {
  assert.throws(
    () => resolvePersistedActionDrafts([{ ...draft(41), draftId: 0 }]),
    /Missing stable draft id/,
  )
})

test("rejects ambiguous draft ids instead of selecting one response", () => {
  assert.throws(
    () => resolvePersistedActionDrafts([draft(41), draft(41, "create_sale_order")]),
    /Ambiguous stable draft id 41/,
  )
})

test("exact readback rejects a different company, organization, draft or malformed status", () => {
  const row = { id: "41", organizationId: "1", companyId: "3", status: "approved", executionRecordId: "9007199254740993", reducerName: "create_sale_order" }
  const scope = { organizationId: 1, companyId: 3, draftId: 41 }
  const payload = exactAiActionDraftPayload({ data: row }, scope)
  assert.equal(payload.executionRecordId, "9007199254740993")
  assert.equal(payload.executionRecordHref, "/sales/orders/9007199254740993")
  for (const invalid of ["4 2", "4_2", "4,2", 9007199254740992]) {
    const malformed = exactAiActionDraftPayload({ data: { ...row, executionRecordId: invalid } }, scope)
    assert.equal(malformed.executionRecordId, null)
    assert.equal(malformed.executionRecordHref, undefined)
  }
  for (const changed of [{ companyId: "4" }, { organizationId: "2" }, { id: "42" }, { status: "invented" }]) {
    assert.throws(() => exactAiActionDraftPayload({ data: { ...row, ...changed } }, scope))
  }
  assert.throws(() => exactAiActionDraftPayload({ data: [row] }, scope))
})

test("exact readback preserves draft event dates from the SpacetimeDB wire", () => {
  const row = {
    id: "41",
    organizationId: "1",
    companyId: "3",
    status: "approved",
    createDate: { microsSinceUnixEpoch: 1767225600123456 },
    reviewedAt: { __timestamp_micros_since_unix_epoch__: "1767225601234567" },
    executedAt: { microsSinceUnixEpoch: "1767225601234567" },
  }
  const scope = { organizationId: 1, companyId: 3, draftId: 41 }
  const payload = exactAiActionDraftPayload({ data: row }, scope)
  assert.equal(payload.proposedAt, "2026-01-01T00:00:00.123456Z")
  assert.equal(payload.reviewedAt, "2026-01-01T00:00:01.234567Z")
  assert.equal(payload.executedAt, "2026-01-01T00:00:01.234567Z")
  const undated = exactAiActionDraftPayload(
    { data: { ...row, createDate: null, reviewedAt: { none: [] }, executedAt: "2026" } },
    scope,
  )
  assert.equal(undated.proposedAt, null)
  assert.equal(undated.reviewedAt, null)
  assert.equal(undated.executedAt, null)
})

test("unsafe numeric identities are never rounded into a different draft or result", () => {
  assert.throws(() => aiActionDraftRowToPayload({ id: "9007199254740993" }))
  const payload = aiActionDraftRowToPayload({ id: 41, status: "approved", executionRecordId: 9007199254740992, reducerName: "create_sale_order" })
  assert.equal(payload.executionRecordId, null)
  assert.equal(payload.executionRecordHref, undefined)
  assert.equal(aiActionDraftRowToPayload({ id: 41, metadata: '{"workflow_instance_id":"9007199254740993"}' }).workflowInstanceId, "9007199254740993")
})

test("exact draft readback uses the registered authoritative route and never a nested collection URL", async () => {
  const realFetch = globalThis.fetch
  const requests: Array<{
    url: string
    cache?: RequestCache
    credentials?: RequestCredentials
  }> = []
  registerLumiereApiClient(
    createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }),
  )
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      cache: init?.cache,
      credentials: init?.credentials,
    })
    // Mirror the real API route distinction that the CI trace exposed.
    if (
      new URL(String(input)).pathname !==
      "/api/authoritative/ai-action-drafts/41"
    )
      return new Response(null, { status: 404 })
    return new Response(
      JSON.stringify({
        data: {
          id: "41",
          organizationId: "1",
          companyId: "3",
          status: "pending",
          reducerName: "create_task",
          paramsJson: '{"name":"Reviewed task"}',
        },
      }),
    )
  }
  try {
    const observed = await fetchAiActionDraftPayload(1, 3, 41)
    assert.equal(observed.draftId, 41)
    assert.equal(observed.status, "pending")
    assert.deepEqual(requests, [
      {
        url: "http://api.test/api/authoritative/ai-action-drafts/41?companyId=3",
        cache: "no-store",
        credentials: "omit",
      },
    ])
  } finally {
    globalThis.fetch = realFetch
    registerLumiereApiClient(null)
  }
})

test("unavailable or foreign-company exact readback never falls back to collection data", async () => {
  const realFetch = globalThis.fetch
  const requests: string[] = []
  registerLumiereApiClient(
    createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }),
  )
  try {
    globalThis.fetch = async (input) => {
      requests.push(String(input))
      return new Response(null, { status: 404 })
    }
    await assert.rejects(
      fetchAiActionDraftPayload(1, 3, 41),
      (error) => error instanceof HttpResponseError && error.status === 404,
    )
    globalThis.fetch = async (input) => {
      requests.push(String(input))
      return new Response(
        JSON.stringify({
          data: {
            id: "41",
            organizationId: "1",
            companyId: "4",
            status: "pending",
          },
        }),
      )
    }
    await assert.rejects(fetchAiActionDraftPayload(1, 3, 41), /current scope/)
    assert.deepEqual(
      requests,
      Array(2).fill(
        "http://api.test/api/authoritative/ai-action-drafts/41?companyId=3",
      ),
    )
  } finally {
    globalThis.fetch = realFetch
    registerLumiereApiClient(null)
  }
})


test("reads the pending inbox for the selected company and keeps denial distinct from empty", async () => {
  const realFetch = globalThis.fetch
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  try {
    let response: Response
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), "http://api.test/api/query/ai-action-drafts-inbox?companyId=3")
      assert.equal(init?.cache, "no-store")
      return response
    }
    response = Response.json({ data: [] })
    assert.deepEqual(await fetchAiActionDraftInboxRows(3), [])
    response = Response.json({ error: "Denied" }, { status: 403 })
    await assert.rejects(fetchAiActionDraftInboxRows(3), (error) => error instanceof HttpResponseError && error.status === 403)
    response = Response.json({})
    await assert.rejects(fetchAiActionDraftInboxRows(3), /Unable to read/)
  } finally {
    globalThis.fetch = realFetch
    registerLumiereApiClient(null)
  }
})

test("review normalizes server requester identities and ignores a masked requester", () => {
  const id = "ad".repeat(32)
  assert.equal(aiActionDraftRowToPayload({ id: 1, proposedBy: { __identity__: "0x" + id.toUpperCase() } }).proposedBy, id)
  assert.equal(aiActionDraftRowToPayload({ id: 1, proposedBy: "hidden" }).proposedBy, undefined)
})

test("the chat run and locked Sales terms survive authoritative readback", () => {
  assert.equal(normalizeGatewayActionDraftResponse({ run_id: 23, drafts: [] }).runId, 23)
  const payload = aiActionDraftRowToPayload({
    id: 41, reducerName: "create_sale_order", metadata: JSON.stringify({
      run_id: 23, review_batch_size: 1, workflow_instance_id: "17",
      sales_review: { contacts: [{ name: "Ada" }], currency_id: 1, total: 11, invoice_policy: "delivery",
        lines: [{ name: "Paper", quantity: 2, price_unit: 5, tax: 1 }] },
    }),
  })
  assert.equal(payload.reviewLocked, true)
  assert.equal(payload.workflowInstanceId, 17)
  assert.deepEqual(payload.salesReview, { customer: "Ada", currencyId: 1, total: 11, invoicePolicy: "delivery",
    lines: [{ name: "Paper", quantity: 2, price: 5, tax: 1 }] })
  assert.equal(aiActionDraftRowToPayload({ id: 41, metadata: '{"run_id":23}' }).reviewLocked, undefined)
})

test("turn recovery requires one exact persisted receipt", () => {
  const recovered = { run_id: 24, recovered_draft_id: 47, drafts: [] }
  assert.deepEqual(normalizeGatewayActionDraftResponse(recovered), { runId: 24, recoveredDraftId: 47, drafts: [] })
  assert.throws(() => normalizeGatewayActionDraftResponse({ recovered_draft_id: 47 }))
  assert.throws(() => normalizeGatewayActionDraftResponse({ ...recovered, recovered_draft_id: 0 }))
  assert.throws(() => normalizeGatewayActionDraftResponse({ ...recovered, drafts: [{
    draft_id: 12, reducer_name: "create_sale_order", params_json: {}, confidence: 1, warnings: [], elevated: true, summary: "Order",
  }] }))
})
