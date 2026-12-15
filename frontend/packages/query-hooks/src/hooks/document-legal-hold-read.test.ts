import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { HttpResponseError } from "@lumiere/api-client/response-error"
import { documentLegalHoldQueryOptions } from "./documents"

test("legal hold reads use the document owning company and distinct actor caches", async context => {
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://erp.test" }))
  context.after(() => registerLumiereApiClient(null))
  const fetch = context.mock.method(globalThis, "fetch", async (_input: string | URL | Request) => Response.json({
    data: [{ id: 2, documentId: 3, isActive: true }],
  }))
  const options = documentLegalHoldQueryOptions(4n, 5n, "alice")
  assert.notDeepEqual(options.queryKey, documentLegalHoldQueryOptions(4n, 5n, "bob").queryKey)
  assert.notDeepEqual(options.queryKey, documentLegalHoldQueryOptions(4n, 6n, "alice").queryKey)
  assert.deepEqual(await options.queryFn(), [{ id: 2, documentId: 3, isActive: true }])
  assert.equal(fetch.mock.calls[0].arguments[0], "http://erp.test/api/query/document-legal-holds?companyId=5")
})

test("legal hold errors and redacted statuses cannot read as no active hold", async context => {
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://erp.test" }))
  context.after(() => registerLumiereApiClient(null))
  const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ error: "Unavailable" }, { status: 503 }))
  const { queryFn } = documentLegalHoldQueryOptions(4n, 5n, "alice")
  await assert.rejects(queryFn(), (error) => error instanceof HttpResponseError && error.status === 503)
  fetch.mock.mockImplementation(async () => Response.json({ data: [{ id: 2, documentId: 3 }] }))
  await assert.rejects(queryFn(), /could not be verified/)
  fetch.mock.mockImplementation(async () => Response.json({ data: [] }))
  assert.deepEqual(await queryFn(), [])
})

test("hold history is allowed but two active holds cannot choose a release target", async context => {
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://erp.test" }))
  context.after(() => registerLumiereApiClient(null))
  const history = [
    { id: 2, documentId: 3, isActive: false },
    { id: 3, documentId: 3, isActive: true },
    { id: 4, documentId: 4, isActive: true },
  ]
  const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ data: history }))
  const { queryFn } = documentLegalHoldQueryOptions(4n, 5n, "alice")
  assert.deepEqual(await queryFn(), history)
  for (const ambiguous of [
    { id: 5, document_id: "3", is_active: true },
    { id: "3", documentId: 7, isActive: true },
    { id: 5, documentId: "007", isActive: true },
    { id: 5, documentId: 7, document_id: 3, isActive: true },
    { id: 5, documentId: 7, isActive: false, is_active: true },
  ]) {
    fetch.mock.mockImplementation(async () => Response.json({ data: [...history, ambiguous] }))
    await assert.rejects(queryFn(), /could not be verified/)
  }
})
