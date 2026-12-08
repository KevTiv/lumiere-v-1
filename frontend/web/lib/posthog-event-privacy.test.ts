import assert from "node:assert/strict"
import test from "node:test"
import { analyticsRouteGroup, privateProductEvent } from "./posthog-event-privacy"

const browserId = "9fc32bb5-002f-48df-a040-bdaa2eaee9ee"
const marker = "protected-telemetry-fixture"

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
