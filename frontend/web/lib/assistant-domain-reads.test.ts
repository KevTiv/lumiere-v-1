import assert from "node:assert/strict"
import test from "node:test"

import {
  assistantFarmPortfolio,
  assistantSalesSummary,
  parseAssistantDomainRead,
  readAssistantDomainRead,
} from "./assistant-domain-reads"

const farmEnabled = { farmEnabled: true }

test("sales totals require a single source and an explicit valid period", () => {
  assert.deepEqual(parseAssistantDomainRead("Total Shop Sales for \"April 2024 Shop\" in February 2024", farmEnabled), {
    kind: "sales", module: "shop_sales", from: "2024-02-01", through: "2024-02-29", label: "April 2024 Shop",
  })
  assert.deepEqual(parseAssistantDomainRead("How much were Customer Sales from 2024-04-01 through 2024-04-09?", farmEnabled), {
    kind: "sales", module: "sales", from: "2024-04-01", through: "2024-04-09",
  })
  for (const query of [
    "What were total historical sales in 2024?",
    "Total Shop Sales and Customer Sales for April 2024",
    "Total Shop Sales for Kicukiro in February 2024",
    "Total Shop Sales from 2024-04-09",
    "Total Shop Sales in February 2024 or March 2024",
    "Sum Shop Sales on 2024-02-30",
    "Total Shop Sales for \"April 2024 Shop\"",
  ]) assert.equal(parseAssistantDomainRead(query, farmEnabled)?.kind, "clarify", query)
  assert.equal(parseAssistantDomainRead("Import the total Shop Sales for April 2024", farmEnabled), undefined)
})

test("saved sales summaries retain exactly scoped currency and record provenance", () => {
  const request = { kind: "sales", module: "shop_sales", from: "2024-04-01", through: "2024-04-09" } as const
  const data = {
    companyId: "4097", module: request.module, from: request.from, through: request.through,
    label: null, included: 2, crossingBoundary: 1, sourceRecordIds: ["9007199254740993", "2"],
    totals: [{ currency: "RWF", reportedAmount: "900719925474.000001" }, { currency: "EUR", reportedAmount: "6" }],
  }
  const reply = assistantSalesSummary({ data }, request, 4097)
  assert.match(reply.content, /RWF 900719925474\.000001/)
  assert.match(reply.content, /EUR 6/)
  assert.match(reply.content, /One observation spans a reporting boundary/)
  assert.equal(reply.sources[0]?.href, "/sales?tab=shop-sales&backfillCompany=4097&backfillRecord=9007199254740993")
  assert.deepEqual(assistantSalesSummary({ data }, request, 5).sources, [])
  assert.deepEqual(assistantSalesSummary({ data: { ...data, sourceRecordIds: ["2", "2"] } }, request, 4097).sources, [])
})

test("an Assistant sales question uses the scoped owner endpoint and reports a read limit", async (t) => {
  const input = parseAssistantDomainRead('Total Customer Sales for "Kicukiro East" in 2024-02', farmEnabled)
  assert.equal(input?.kind, "sales")
  if (input?.kind !== "sales") return
  const fetch = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const route = new URL(String(url), "https://erp.example.test")
    assert.equal(route.pathname, "/api/module-backfill/sales/sales-summary")
    assert.deepEqual(Object.fromEntries(route.searchParams), {
      companyId: "4097", from: "2024-02-01", through: "2024-02-29", label: "Kicukiro East",
    })
    assert.equal(init?.credentials, "include")
    return new Response(null, { status: 422 })
  })
  const result = await readAssistantDomainRead(input, { companyId: 4097, locale: "en" })
  assert.equal(fetch.mock.callCount(), 1)
  assert.match(result.content, /Choose a shorter period/)
  assert.deepEqual(result.sources, [])
})

test("farm reads resolve named references and explicit IDs with a shared reporting cutoff", () => {
  assert.deepEqual(parseAssistantDomainRead('Compare flocks "East and West" and #42 as of 2024-09-30', farmEnabled), {
    kind: "farm", selectors: [{ reference: "East and West" }, { id: "42" }], asOf: "2024-09-30",
  })
  assert.deepEqual(parseAssistantDomainRead('Show metrics for flock "42"', farmEnabled), {
    kind: "farm", selectors: [{ reference: "42" }], asOf: undefined,
  })
  assert.deepEqual(parseAssistantDomainRead("Show headcount for all flocks as of 2024-09-30", farmEnabled), {
    kind: "farm_portfolio", asOf: "2024-09-30",
  })
  assert.equal(parseAssistantDomainRead("Show headcount for all flocks", { farmEnabled: false }), undefined)
  assert.equal(parseAssistantDomainRead("Record mortality for flock East", farmEnabled), undefined)
  assert.equal(parseAssistantDomainRead("Compare flocks #2 and #9999999999999999999", farmEnabled)?.kind, "clarify")
})

test("farm portfolio never turns insufficient headcount into a zero total", () => {
  const data = {
    companyId: "4097", asOf: "2024-09-30", batches: 1, recordedDeaths: "12",
    liveHeadcount: null, sources: [{ id: "42", reference: "East" }],
  }
  const result = assistantFarmPortfolio({ data }, 4097, "en", "2024-09-30")
  assert.match(result.content, /Recorded deaths — 12/)
  assert.match(result.content, /Insufficient records for a company total/)
  assert.equal(result.sources[0]?.href, "/farm-batches/42?view=metrics&asOf=2024-09-30")
  assert.deepEqual(assistantFarmPortfolio({ data }, 9, "en").sources, [])
  assert.deepEqual(assistantFarmPortfolio({ data }, 4097, "en", "2024-09-29").sources, [])
})

test("workbook activity reads an ordered company feed and cites the reviewed proposal", async (t) => {
  const request = parseAssistantDomainRead("What changed in our workbooks?", farmEnabled)
  assert.deepEqual(request, { kind: "workbook_activity" })
  assert.equal(parseAssistantDomainRead("Update our workbooks", farmEnabled), undefined)
  if (request?.kind !== "workbook_activity") return
  const workbookId = "a".repeat(32)
  const proposalId = "b".repeat(32)
  const page = {
    organizationId: "77", companyId: "10", hasMore: false,
    events: [{ workbookId, proposalId, name: "Sales ledger", position: "2", kind: "review_prepared",
      revision: 1, occurredAt: "2026-01-01T10:00:00.000000Z" }],
  }
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const route = new URL(String(url), "https://erp.example.test")
    assert.equal(route.pathname, "/api/sales-workbook-activity")
    assert.equal(route.searchParams.get("companyId"), "10")
    return Response.json(page)
  })
  const options = { organizationId: 77, companyId: 10, locale: "en" }
  const answer = await readAssistantDomainRead(request, options)
  assert.match(answer.content, /Revision prepared for review/)
  assert.match(answer.sources[0]?.href ?? "", new RegExp(proposalId))
  assert.equal((await readAssistantDomainRead(request, { ...options, organizationId: 78 })).sources.length, 0)
  page.events.push(page.events[0]!)
  assert.equal((await readAssistantDomainRead(request, options)).sources.length, 0)
})

test("preparing a named workbook resolves exactly one scoped original and returns the immutable review", async t => {
  const { requestedWorkbookReview, prepareAssistantWorkbook } = await import("./assistant-workbook-review")
  const book = "a".repeat(32), proposal = "b".repeat(32), digest = "f".repeat(64)
  const selector = requestedWorkbookReview('Prepare workbook "Daily Orders" for review')
  assert.deepEqual(selector, { name: "Daily Orders" })
  assert.equal(requestedWorkbookReview('Prepare workbook "Daily Orders" and publish'), undefined)
  assert.deepEqual(requestedWorkbookReview(`Check Sales workbook #${book}`), { id: book })
  const scope = { companyId: 7, organizationId: 8 }
  const page = { companyId: "7", organizationId: "8", workbooks: [{ id: book, name: "Daily Orders", revision: 3 }], hasMore: false }
  const base = { workbookId: book, sourceSha256: digest, expectedRevision: 3 }
  const review = { ...base, proposalId: proposal, rows: [{ state: "changed" }, { state: "conflict" }] }
  let prepared = 0
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://erp.example.test")
    if (url.pathname === "/api/sales-workbook-directory") {
      assert.equal(url.searchParams.get("companyId"), "7")
      assert.equal(url.searchParams.get("search"), "Daily Orders")
      return Response.json(page)
    }
    assert.equal(url.pathname, "/api/ai/workbooks/prepare")
    assert.equal(init?.method, "POST")
    assert.deepEqual(JSON.parse(String(init?.body)), { companyId: 7, workbookId: book })
    prepared++
    return Response.json({ ...base, status: "prepared", proposal: review })
  })
  const reply = await prepareAssistantWorkbook(selector!, scope)
  assert.match(reply.content, /1 changed/)
  assert.match(reply.content, /1 conflicting/)
  assert.equal(reply.sources[0]?.href, `/settings?section=imports&workbookId=${book}&companyId=7&proposalId=${proposal}#guided-import`)
  page.hasMore = true
  const ambiguous = await prepareAssistantWorkbook(selector!, scope)
  assert.match(ambiguous.content, /Choose the workbook/)
  assert.equal(prepared, 1)
  page.hasMore = false
  page.workbooks.push({id:"f".repeat(32), name:"Daily Orders", revision:3})
  assert.match((await prepareAssistantWorkbook(selector!, scope)).content, /Choose the workbook/)
  assert.equal(prepared, 1)
  page.workbooks.pop()
  page.companyId = "9"
  await assert.rejects(prepareAssistantWorkbook(selector!, scope), /scope changed/)
  assert.equal(prepared, 1)
  page.companyId = "7"
  page.workbooks[0]!.revision = 4
  await assert.rejects(prepareAssistantWorkbook(selector!, scope), /does not match/)
  review.sourceSha256 = "e".repeat(64)
  await assert.rejects(prepareAssistantWorkbook({ id: book }, scope), /does not match/)
})
