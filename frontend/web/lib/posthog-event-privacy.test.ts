import assert from "node:assert/strict"
import test from "node:test"
import { analyticsRouteGroup, privateProductEvent } from "./posthog-event-privacy"
import { reachedWorkflowDestination } from "./workflow-search-events"

const browserId = "9fc32bb5-002f-48df-a040-bdaa2eaee9ee"
const marker = "protected-telemetry-fixture"

test("workflow search exports allowlisted keys without terms, URLs or identifiers", () => {
  const base = { distinct_id: browserId, $geoip_disable: true }
  const sensitive = { distinct_id: browserId, query: marker, href: marker, companyId: 7, recordId: 42, $current_url: marker }
  for (const event of ["workflow_search_selected", "workflow_search_arrived"]) {
    const capture = (workflow_key: string) => privateProductEvent({
      event, uuid: browserId, properties: { ...sensitive, workflow_key },
    })
    for (const key of ["cycleCount", "weighIn", "timeEntries", "creditHold", "reviewProposal"]) {
      assert.deepEqual(capture(key)?.properties, { ...base, workflow_key: key })
    }
    assert.equal(capture(marker), null)
  }
  assert.deepEqual(privateProductEvent({
    event: "workflow_search_empty", uuid: browserId, properties: { ...sensitive, workflow_key: marker },
  })?.properties, base)
})

test("workflow transitions expose only recognized operation names and bounded outcomes", () => {
  const capture = (transitionId: string) => privateProductEvent({
    event: "workflow_transition", uuid: browserId,
    properties: { distinct_id: browserId, transitionId, runKey: marker, organization_id: marker, status: "applied" },
  })?.properties
  const base = { distinct_id: browserId, $geoip_disable: true, status: "applied" }
  assert.deepEqual(capture(marker), base)
  assert.deepEqual(capture("accounting.invoice.post"), { ...base, transition_key: "accounting.invoice.post" })
})

test("arrival requires the selected path and every target parameter", () => {
  const href = "/projects?tab=timesheets&filter=projectId%3A3"
  const params = new URLSearchParams("extra=1&filter=projectId%3A3&tab=timesheets")
  assert.equal(reachedWorkflowDestination(href, "/projects", params), true)
  assert.equal(reachedWorkflowDestination(href, "/tasks", params), false)
  params.set("filter", "projectId:30")
  assert.equal(reachedWorkflowDestination(href, "/projects", params), false)
  assert.equal(reachedWorkflowDestination("/proposals/17", "/proposals/18", params), false)
})

test("external analytics retain an anonymous event and bounded metrics", () => {
  const result = privateProductEvent({
    event: "ai_import_completed",
    uuid: browserId,
    $set: { organization_name: marker },
    $set_once: { $initial_current_url: marker },
    properties: {
      distinct_id: browserId,
      $current_url: `https://lumiere.example/import?question=${marker}`,
      $referrer: marker,
      rows_imported: 4,
      duplicates_skipped: 2,
      ai_mapped: true,
      tenant_id: 42,
      template_id: marker,
      attachment: marker,
    },
  })
  assert.deepEqual(result?.properties, {
    distinct_id: browserId,
    $geoip_disable: true,
    rows_imported: 4,
    duplicates_skipped: 2,
    ai_mapped: true,
  })
  assert.ok(!JSON.stringify(result).includes(marker))
})

test("replay, exceptions, custom event names, and identified events stay out", () => {
  for (const event of ["$snapshot", "$exception", "$autocapture", "$identify", marker]) {
    assert.equal(privateProductEvent({ event, uuid: browserId, properties: { distinct_id: browserId } }), null)
  }
  assert.equal(privateProductEvent({
    event: "user_signed_in",
    uuid: browserId,
    properties: { distinct_id: "user@example.test" },
  }), null)
})

test("page views carry only a known route group", () => {
  assert.equal(analyticsRouteGroup(`/documents/${marker}?detail=${marker}`), "documents")
  assert.equal(analyticsRouteGroup(`/${marker}`), "other")
  const result = privateProductEvent({
    event: "$pageview",
    uuid: browserId,
    properties: { distinct_id: browserId, route_group: marker, $current_url: marker },
  })
  assert.deepEqual(result?.properties, {
    distinct_id: browserId,
    $geoip_disable: true,
    route_group: "other",
  })
})

test("assistant analytics allow only anonymous counts without ERP identity, scope or content", () => {
  for (const event of ["assistant_opened", "assistant_turn_submitted", "assistant_recovery_clicked"]) {
    assert.deepEqual(privateProductEvent({
      event, uuid: browserId, properties: {
        distinct_id: browserId, actor: marker, organization_id: 7, company_id: 11,
        run_id: 42, prompt: marker, response: marker, attachment: marker,
      },
    })?.properties, { distinct_id: browserId, $geoip_disable: true })
    assert.equal(privateProductEvent({
      event, uuid: browserId, properties: { distinct_id: "lumiere:" + "a".repeat(64) },
    }), null)
  }
})
