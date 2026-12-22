import assert from "node:assert/strict"
import test from "node:test"
import { pinnedSourceReview } from "@lumiere/query-hooks/hooks/source-review-navigation"
import { getProductSurfaceForPathname, isFirstOrgRouteAdmitted } from "@lumiere/ui/lib/product-surface-catalog"
import { i18n, resources } from "../../../../packages/i18n/src/config"
import { processingRunLinks, processingPosition, processingReturnHref } from "./farm-processing-navigation"
import { selectedJobFilter, farmPageCursors, farmPageHref, farmSnapshotHref } from "./farm-pagination"
import { farmEventPrefill } from "./farm-assistant-prefill"
import { farmRevisionFields } from "./farm-event-revision"
import { farmPerformanceSeries } from "./farm-performance"
import { farmAgeCutoff, farmAgeObservation, farmMarginEstimate } from "./farm-age-comparison"
import type { FarmBatchDetail, FarmMetrics } from "./farm-batch-model"
import {
  FarmApiError,
  usesFlockEvents,
  eventSummary,
  farmApiPath,
  farmEventLabels,
  type FarmEvent,
  farmDate,
  farmImportHref,
  farmSourceReviewHref,
  farmRecordId,
  farmResponse,
  selectedFarmEventKind,
  selectedFarmView,
} from "./farm-batch-model"

test("farm action URLs preserve scoped identifiers and fall back for invalid views or dates", () => {
  assert.equal(farmRecordId("9007199254740993"), true)
  assert.equal(farmRecordId("18446744073709551616"), false)
  assert.equal(farmRecordId("../overview"), false)
  assert.equal(farmDate("2026-02-29"), undefined)
  assert.equal(farmDate("2024-02-29"), "2024-02-29")
  assert.equal(selectedFarmView("costs"), "costs")
  assert.equal(selectedFarmView("native-links"), "overview")
  assert.equal(selectedFarmEventKind("weighIn"), "weighIn")
  assert.equal(selectedFarmEventKind("__proto__"), "intake")
  assert.equal(
    farmApiPath("4097", "/42", { asOf: "2026-11-01" }),
    "/api/farm-batches/42?asOf=2026-11-01&companyId=4097",
  )
})

test("processing summaries preserve zero measured output and omit absent live weight", () => {
  assert.equal(
    eventSummary(
      {
        id: "42",
        revision: 1,
        kind: "processing",
        businessDate: "2026-11-01",
        count: 7,
        sellableWeightKg: 0,
      },
      "en",
      i18n.getFixedT("en"),
    ),
    "7 animals · 0 kg sellable",
  )
})

test("farm comparisons require consecutive revisions with matching event IDs and kinds", () => {
  const t = i18n.getFixedT("en")
  const before = { id: "9007199254740993", kind: "intake", businessDate: "2026-03-19", revision: 3, count: 8 } as const
  const after = { ...before, revision: 4, count: 6 }
  const fields = (previous?: FarmEvent) => farmRevisionFields(previous, after, "en", t)
  assert.deepEqual(fields(before).map(field => field.id), ["count"])
  assert.deepEqual(fields(), [])
  assert.deepEqual(fields({ ...before, id: "9007199254740992" }), [])
  assert.deepEqual(fields({ ...before, revision: 2 }), [])
  assert.deepEqual(fields({ ...before, revision: 4 }), [])
  assert.deepEqual(fields({ ...before, revision: 5 }), [])
  assert.deepEqual(fields({ ...before, kind: "transferOut" }), [])
  assert.deepEqual(fields({ ...before, kind: "feedUsage", quantityKg: 8, feedProduct: "Starter" }), [])
})

test("farm revisions show exact sampled quantities, dates and feed products in the selected locale", () => {
  const t = i18n.getFixedT("fr")
  const feed = { id: "71", kind: "feedUsage", businessDate: "2026-03-19", revision: 1, quantityKg: 1.0001, feedProduct: "Starter" } as const
  const fields = farmRevisionFields(feed, {
    ...feed, revision: 2, businessDate: "2026-03-20", quantityKg: 1.0002, feedProduct: "Grower",
  }, "fr", t)
  assert.deepEqual(fields.map(field => field.id), ["businessDate", "feedProduct", "quantityKg"])
  assert.equal(eventSummary(feed, "fr", t), "1,0001 kg · Starter")
  assert.equal(fields[2]?.label, t("farmBatches.feedConsumedKg"))
  assert.deepEqual(fields[2]?.before, { kind: "value", value: "1,0001" })
  assert.deepEqual(fields[2]?.after, { kind: "value", value: "1,0002" })

  const weigh = { id: "71", kind: "weighIn", businessDate: "2026-03-19", revision: 1, sampleCount: 2, totalWeightKg: 4 } as const
  const equalMean = { ...weigh, revision: 2, sampleCount: 4, totalWeightKg: 8 }
  assert.deepEqual(farmRevisionFields(weigh, equalMean, "fr", t).map(field => field.id), ["sampleCount", "totalWeightKg"])
  const coverage = { id: "71", kind: "feedCoverage", businessDate: "2026-03-19", revision: 1, fromExclusive: "2026-03-01" } as const
  const corrected = { ...coverage, revision: 2, fromExclusive: "2026-03-02" }
  assert.deepEqual(farmRevisionFields(coverage, corrected, "fr", t).map(field => field.id), ["fromExclusive"])
})

test("processing corrections distinguish an unrecorded measurement from a measured zero", () => {
  const before = { id: "71", kind: "processing", businessDate: "2026-03-19", revision: 1, count: 4 } as const
  const after = { ...before, revision: 2, liveWeightKg: 12, sellableWeightKg: 0 }
  const fields = farmRevisionFields(before, after, "en", i18n.getFixedT("en"))
  assert.deepEqual(fields.map(field => field.id), ["liveWeightKg", "sellableWeightKg"])
  assert.deepEqual(fields[1]?.before, { kind: "unavailable" })
  assert.deepEqual(fields[1]?.after, { kind: "value", value: "0" })
})

test("performance plots keep exact observations and leave gaps through the selected business date", () => {
  const date = "2026-11-03"
  const events: FarmEvent[] = [
    { id: "1", revision: 1, kind: "weighIn", businessDate: date, sampleCount: 6, totalWeightKg: 7.5 },
    { id: "2", revision: 1, kind: "feedUsage", businessDate: date, feedProduct: "Starter", quantityKg: 25 },
    { id: "3", revision: 1, kind: "feedUsage", businessDate: date, feedProduct: "Grower", quantityKg: 12 },
    { id: "4", revision: 1, kind: "mortality", businessDate: date, count: 0 },
    { id: "5", revision: 1, kind: "processing", businessDate: "2026-11-05", count: 14 },
    { id: "6", revision: 1, kind: "mortality", businessDate: "2026-11-32", count: 1 },
  ]
  const series = farmPerformanceSeries(events, "2026-11-04")
  assert.deepEqual(series.weighIn.map(({ value, event }) => [value, event.id]), [[1.25, "1"]])
  assert.deepEqual(series.feedUsage.map(({ value, event }) => [value, event.id]), [[25, "2"], [12, "3"]])
  assert.deepEqual(series.mortality.map(({ value, event }) => [value, event.id]), [[0, "4"]])
  assert.deepEqual(series.processing, [])
  assert.equal(series.weighIn[0]?.day, series.feedUsage[0]?.day)
})

test("assistant prefills only unambiguous scoped observations", () => {
  assert.deepEqual(
    farmEventPrefill("mortality", "Record mortality for batch #42 of 12 birds on 2026-11-15."),
    {
      count: 12,
      businessDate: "2026-11-15",
    },
  )
  assert.deepEqual(farmEventPrefill("weighIn", "We weighed 12 birds; total sampled weight 17.2 kg."), {
    sampleCount: 12,
    totalWeightKg: 17.2,
  })
  const ambiguous = farmEventPrefill("mortality", "12 birds on 2026-11-15 or 14 birds on 2026-11-16")
  assert.equal(ambiguous.count, undefined)
  assert.equal(ambiguous.businessDate, undefined)
  assert.equal(
    farmEventPrefill("weighIn", "We weighed 12 birds at 2 kg each.").totalWeightKg,
    undefined,
  )
})

test("a successful HTTP response without a native result still requires confirmation", async (context) => {
  const fetch = context.mock.method(globalThis, "fetch", async () => Response.json("Unexpected result"))
  await assert.rejects(
    farmResponse("/api/farm-batches"),
    (error) => error instanceof FarmApiError && error.status === 502,
  )
  fetch.mock.mockImplementation(async () => Response.json({ data: [], nextBeforeId: "42" }))
  assert.deepEqual(await farmResponse("/api/farm-batches"), { data: [], nextBeforeId: "42" })
})

test("farm import and pinned provenance stay inside the admitted Farm Batches product surface", () => {
  const companyId = "4097"
  const intake = new URL(farmImportHref(companyId), "https://erp.test")
  assert.equal(intake.pathname, "/farm-batches/import")
  assert.equal(intake.searchParams.get("companyId"), companyId)
  assert.equal(intake.hash, "#start-import")
  const surface = getProductSurfaceForPathname(intake.pathname)
  assert.equal(surface?.id, "farm-batches")
  assert.equal(isFirstOrgRouteAdmitted(surface!.id, false), true)

  const source = { reviewBatchId: "24", reviewItemId: "9007199254740993", revision: 3 }
  const href = farmSourceReviewHref(companyId, source)
  assert.ok(href)
  const review = new URL(href, "https://erp.test")
  assert.equal(review.pathname, intake.pathname)
  assert.equal(review.hash, "#source-review-history")
  assert.deepEqual(pinnedSourceReview(review.search, companyId), {
    batchId: source.reviewBatchId, itemId: source.reviewItemId, revision: 3,
  })
  assert.equal(pinnedSourceReview(review.search, "4098"), null)
  assert.equal(farmSourceReviewHref(companyId, { ...source, revision: 0 }), undefined)
  assert.equal(farmSourceReviewHref(companyId, { file: "old.csv", row: 8 }), undefined)
})

test("list cursors survive a detail round trip and step back to each prior page", () => {
  const scope = JSON.stringify([12, "4097"])
  const cursors = ["63", "43", "23"]
  const href = farmPageHref(scope, cursors, "/farm-batches/21")
  const detail = new URL(farmSnapshotHref(href, "2026-11-01", "metrics"), "https://example.test")
  assert.equal(detail.searchParams.get("view"), "metrics")
  assert.equal(detail.searchParams.get("asOf"), "2026-11-01")
  const datedEvent = new URL(farmSnapshotHref(href, "2026-11-01", "history", "44"), detail)
  assert.equal(datedEvent.searchParams.get("eventId"), "44")
  assert.deepEqual(farmPageCursors(datedEvent.searchParams, scope), cursors)
  assert.equal(farmSnapshotHref("/farm-batches/21", "2026-11-01", "history"), "/farm-batches/21?asOf=2026-11-01&view=history")
  const list = new URL(farmPageHref(scope, farmPageCursors(detail.searchParams, scope)), detail)
  assert.equal(list.pathname, "/farm-batches")
  assert.equal(list.searchParams.has("view"), false)
  assert.equal(list.searchParams.has("asOf"), false)
  for (let length = cursors.length; length > 0; length--) {
    const current = farmPageCursors(list.searchParams, scope)
    assert.deepEqual(current, cursors.slice(0, length))
    list.href = new URL(farmPageHref(scope, current.slice(0, -1)), list).href
  }
  assert.equal(list.search, "")
  assert.deepEqual(farmPageCursors(detail.searchParams, JSON.stringify([12, "4098"])), [])
  assert.deepEqual(farmPageCursors(detail.searchParams, JSON.stringify([13, "4097"])), [])
  detail.searchParams.append("beforeId", "../other")
  assert.deepEqual(farmPageCursors(detail.searchParams, scope), [])
})

test("Farm list, detail, forms, history, metrics, and import copy are translated in each supported locale", () => {
  const event: FarmEvent = {
    id: "42",
    revision: 1,
    kind: "processing",
    businessDate: "2026-11-01",
    count: 7,
    sellableWeightKg: 0,
  }
  for (const [language, title, summary] of [
    ["fr", "Production et interventions", "7 animaux · 0 kg commercialisables"],
    ["rw-x-en", "Umusaruro n’imirimo", "Amatungo 7 · Ibiro 0 bigurishwa"],
    ["rw-x-fr", "Umusaruro n’imirimo", "Amatungo 7 · Ibiro 0 bigurishwa"],
    ["sw", "Uzalishaji na kazi", "Mifugo 7 · Kilo 0 zinazoweza kuuzwa"],
    ["pt-BR", "Produção e serviços", "7 animais · 0 kg vendáveis"],
  ] as const) {
    const t = i18n.getFixedT(language)
    assert.equal(t("farmBatches.farmBatches"), title)
    assert.equal(eventSummary(event, language, t), summary)
    for (const key of [
      "farmBatches.previousPage",
      "farmBatches.currentPage",
      "farmBatches.summary",
      "farmBatches.newFarmBatch",
      "farmBatches.recordFarmEvent",
      "farmBatches.eventRevisions",
      "farmBatches.feedConversionRatio",
      "farmBatches.importFarmBatchEvents",
      ...Object.values(farmEventLabels),
    ] as const) {
      assert.notEqual(t(key, { id: "42" }), i18n.getFixedT("en")(key, { id: "42" }))
    }
  }
  const keys = Object.keys(resources.en.translation.farmBatches)
  for (const language of ["fr", "rw", "sw", "pt-BR"] as const) {
    assert.deepEqual(Object.keys(resources[language].translation.farmBatches), keys)
    assert.deepEqual(Object.keys(resources[language].translation.batchFlow), Object.keys(resources.en.translation.batchFlow))
  }
})

test("processing links target the same event, order, scoped run and list position", () => {
  const scope = JSON.stringify([2, "4097"])
  const search = new URLSearchParams({
    listScope: scope, asOf: "2026-11-02", processingBefore: "400", form: "new-event", returnTo: "https://example.com",
  })
  search.append("beforeId", "50")
  search.append("beforeId", "45")
  const links = processingRunLinks(search, scope, "42", "301", "9007199254740997")
  assert.ok(links)
  const event = new URL(links.event, "https://example.test")
  assert.equal(event.pathname, "/farm-batches/42")
  assert.equal(event.searchParams.get("view"), "history")
  assert.equal(event.searchParams.get("eventId"), "301")
  const order = new URL(links.order, "https://example.test")
  assert.equal(order.pathname, "/manufacturing/orders/9007199254740997")
  assert.equal(order.searchParams.get("tab"), "materials")
  assert.equal(order.searchParams.has("form"), false)
  assert.equal(order.searchParams.has("returnTo"), false)
  const back = processingReturnHref(order.searchParams, 2, 4097n)
  assert.equal(back, links.origin)
  const params = new URL(links.origin, "https://example.test").searchParams
  assert.deepEqual(params.getAll("beforeId"), ["50", "45"])
  assert.equal(params.get("asOf"), "2026-11-02")
  assert.equal(params.get("view"), "processing")
  assert.deepEqual(processingPosition(params, scope), { before: "400", eventId: "301" })
  assert.equal(processingReturnHref(order.searchParams, 2, 4098n), null)
  assert.equal(processingReturnHref(order.searchParams, 3, 4097n), null)
  assert.deepEqual(processingPosition(params, "foreign"), { before: null, eventId: null })
  order.searchParams.set("farmBatch", "../orders")
  assert.equal(processingReturnHref(order.searchParams, 2, 4097n), null)
  assert.equal(processingRunLinks(search, scope, "42", "301", "18446744073709551616"), null)
})

test("age snapshots compare elapsed dates, skip later events and never interpolate missing weigh-ins", () => {
  const cutoff = "2024-02-29"
  assert.equal(farmAgeCutoff("2024-02-15", 14, cutoff), cutoff)
  assert.equal(farmAgeCutoff("2024-02-08", 21, cutoff), cutoff)
  assert.equal(farmAgeCutoff("2024-02-02", 28, cutoff), null)
  assert.equal(farmAgeCutoff("2024-02-30", 14, cutoff), null)
  const sample: FarmEvent = { id: "1", revision: 1, kind: "weighIn", businessDate: cutoff, sampleCount: 2, totalWeightKg: 3 }
  const batch: FarmBatchDetail = {
    id: "10", revision: 8, reference: "A", species: "chicken", startDate: "2024-02-15", location: "A",
    asOf: cutoff, liveHeadcount: 10, metrics: { asOf: cutoff } as FarmMetrics,
    events: [
      sample,
      { id: "2", revision: 1, kind: "feedUsage", businessDate: cutoff, feedProduct: "Starter", quantityKg: 36 },
      { id: "3", revision: 1, kind: "feedUsage", businessDate: "2024-03-01", feedProduct: "Grower", quantityKg: 8 },
    ],
  }
  const result = farmAgeObservation(batch, batch, cutoff)
  assert.deepEqual(result?.sample, { id: "1", count: 2, meanKg: 1.5 })
  assert.equal(result?.recordedFeedKg, 36)
  const changed = (edits: Partial<FarmBatchDetail>) => farmAgeObservation(batch, { ...batch, ...edits }, cutoff)
  assert.equal(changed({ events: [sample, { ...sample, id: "7" }] })?.sample, null)
  assert.equal(changed({ events: [{ ...sample, businessDate: "2024-02-28" }] })?.sample, null)
  assert.equal(changed({ events: [] })?.recordedFeedKg, null)
  assert.equal(changed({ id: "11" }), null)
  assert.equal(changed({ revision: 9 }), null)
  assert.equal(changed({ asOf: "2024-03-01" }), null)
})

test("farm scenario requires explicit costs and keeps negative margin visible", () => {
  assert.deepEqual(farmMarginEstimate("25", "3000", "3100"), { revenue: 75000, margin: -2500 })
  assert.equal(farmMarginEstimate("25", "3000", ""), null)
  assert.equal(farmMarginEstimate("0", "3000", "3100"), null)
  assert.equal(farmMarginEstimate("25", "-3000", "3100"), null)
})

test("job filters survive pagination and never treat service or crop work as a flock", () => {
  const params = new URL(farmPageHref("scope", ["101"], "/farm-batches", "review"), "https://example.test").searchParams
  assert.equal(selectedJobFilter(params), "review")
  assert.deepEqual(farmPageCursors(params, "scope"), ["101"])
  assert.deepEqual(farmPageCursors(params, "other"), [])
  assert.equal(selectedJobFilter(new URLSearchParams("jobs=unknown")), undefined)
  assert.equal(usesFlockEvents(), true)
  for (const kind of ["production", "poultry", "farming", "manufacturing", "service"] as const) {
    assert.equal(usesFlockEvents({ id: "1", kind, name: "Job", steps: [] }), kind === "poultry")
  }
})
