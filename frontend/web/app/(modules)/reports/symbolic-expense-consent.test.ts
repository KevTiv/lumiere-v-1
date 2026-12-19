import assert from "node:assert/strict"
import test from "node:test"
import { syntheticActor } from "../../../tests/symbolic-expense-fixture"
import {
  DAY_SECONDS,
  buildActivationPayload,
  buildEndpointPayload,
  buildGrantPayload,
  buildRevokePayload,
  computeGrantExpiryUnix,
  draftFromEndpoint,
  emptyEndpointDraft,
  formatUnixUtc,
  isEndpointExpired,
  parseValidUntilDateUnix,
  personalGrantStatus,
  readConsentState,
} from "./symbolic-expense-consent"

const scope = { actor: syntheticActor, organizationId: 1, companyId: 1 }
const nowUnix = 1_775_000_000 // 2026-03-31T23:33:20Z

function makeEndpoint(overrides: Record<string, unknown> = {}) {
  return {
    endpointRowId: "9007199254740993",
    endpointId: "claude-desktop-eu",
    clientId: "client-symbolic-v1",
    issuer: "https://issuer.example.test",
    audience: "https://api.lumiere.example.test/mcp",
    placementGeneration: 1,
    validUntilUnix: nowUnix + 60 * DAY_SECONDS,
    zeroRetention: true,
    enabled: true,
    revision: 2,
    permittedActions: ["Propose unbound expense layout only"],
    deniedActions: ["No ERP values", "No report execution", "No PDF bytes", "No internal identifiers"],
    grant: {
      grantId: "18446744073709551615",
      endpointRevision: 2,
      revision: 1,
      expiresAtUnix: nowUnix + 7 * DAY_SECONDS,
      revoked: false,
      active: true,
    },
    ...overrides,
  }
}

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: "1",
    companyId: 1,
    actorIdentity: syntheticActor,
    nowUnix,
    canConfigureEndpoints: true,
    canManageTenantActivation: true,
    canManagePersonalGrant: true,
    endpoints: [makeEndpoint()],
    ...overrides,
  }
}

test("readConsentState validates strict payload, drops actorIdentity, and rejects scope mismatches", () => {
  const parsed = readConsentState(makePayload(), scope)
  assert.ok(parsed)
  assert.equal(parsed.endpoints.length, 1)
  assert.equal(parsed.endpoints[0]?.endpointRowId, "9007199254740993")
  assert.equal("actorIdentity" in parsed, false)
  assert.doesNotMatch(JSON.stringify(parsed), new RegExp(syntheticActor))

  assert.equal(readConsentState(makePayload(), { ...scope, companyId: 2 }), null)
  assert.equal(readConsentState(makePayload(), { ...scope, organizationId: 2 }), null)
  assert.equal(readConsentState(makePayload(), { ...scope, actor: "cd".repeat(32) }), null)
  assert.equal(readConsentState(makePayload(), { ...scope, actor: "unknown" }), null)

  for (const invalid of [
    null,
    makePayload({ extraField: "unexpected" }),
    makePayload({ organizationId: "0" }),
    makePayload({ endpoints: [makeEndpoint({ endpointId: "bad id" })] }),
    makePayload({ endpoints: [makeEndpoint({ issuer: "http://insecure.example.test" })] }),
    makePayload({ endpoints: [makeEndpoint({ audience: "https://api.example.test?x=1" })] }),
    makePayload({ endpoints: [makeEndpoint({ clientId: "bad*client" })] }),
    makePayload({ endpoints: [makeEndpoint({ permittedActions: [] })] }),
    makePayload({ endpoints: [makeEndpoint({ deniedActions: [] })] }),
    makePayload({ endpoints: [makeEndpoint({ endpointRowId: "18446744073709551616" })] }),
    makePayload({ endpoints: [makeEndpoint({ unexpected: true })] }),
    makePayload({ endpoints: [makeEndpoint(), makeEndpoint({ endpointRowId: "9007199254740994" })] }),
    makePayload({ endpoints: [makeEndpoint(), makeEndpoint({ endpointId: "other-endpoint" })] }),
  ]) {
    assert.equal(readConsentState(invalid, scope), null, JSON.stringify(invalid))
  }
})

test("readConsentState rejects contradictory active grant claims", () => {
  for (const endpoint of [
    makeEndpoint({ enabled: false }),
    makeEndpoint({ validUntilUnix: nowUnix }),
    makeEndpoint({ revision: 3 }),
    makeEndpoint({
      grant: {
        grantId: "42",
        endpointRevision: 2,
        revision: 1,
        expiresAtUnix: nowUnix,
        revoked: false,
        active: true,
      },
    }),
    makeEndpoint({
      grant: {
        grantId: "42",
        endpointRevision: 2,
        revision: 1,
        expiresAtUnix: nowUnix + DAY_SECONDS,
        revoked: true,
        active: true,
      },
    }),
  ]) {
    assert.equal(readConsentState(makePayload({ endpoints: [endpoint] }), scope), null)
  }
})

test("personalGrantStatus distinguishes active, revoked, stale, expired, inactive, and not_granted", () => {
  const parsed = readConsentState(
    makePayload({
      endpoints: [
        makeEndpoint({ endpointId: "ep-active", endpointRowId: "1" }),
        makeEndpoint({ endpointId: "ep-none", endpointRowId: "2", grant: null }),
        makeEndpoint({
          endpointId: "ep-revoked",
          endpointRowId: "3",
          grant: { grantId: "30", endpointRevision: 2, revision: 2, expiresAtUnix: nowUnix + DAY_SECONDS, revoked: true, active: false },
        }),
        makeEndpoint({
          endpointId: "ep-stale",
          endpointRowId: "4",
          revision: 3,
          grant: { grantId: "40", endpointRevision: 2, revision: 1, expiresAtUnix: nowUnix + DAY_SECONDS, revoked: false, active: false },
        }),
        makeEndpoint({
          endpointId: "ep-expired",
          endpointRowId: "5",
          grant: { grantId: "50", endpointRevision: 2, revision: 1, expiresAtUnix: nowUnix - 1, revoked: false, active: false },
        }),
        makeEndpoint({
          endpointId: "ep-inactive",
          endpointRowId: "6",
          enabled: false,
          grant: { grantId: "60", endpointRevision: 2, revision: 1, expiresAtUnix: nowUnix + DAY_SECONDS, revoked: false, active: false },
        }),
      ],
    }),
    scope,
  )
  assert.ok(parsed)
  const statuses = parsed.endpoints.map(ep => [ep.endpointId, personalGrantStatus(ep, nowUnix)])
  assert.deepEqual(statuses, [
    ["ep-active", "active"],
    ["ep-none", "not_granted"],
    ["ep-revoked", "revoked"],
    ["ep-stale", "stale"],
    ["ep-expired", "expired"],
    ["ep-inactive", "inactive"],
  ])
})

test("computeGrantExpiryUnix enforces 1..30 day bounds and clamps to endpoint validUntilUnix", () => {
  const farValidUntil = nowUnix + 90 * DAY_SECONDS
  assert.deepEqual(computeGrantExpiryUnix(nowUnix, farValidUntil, 7), {
    expiresAtUnix: nowUnix + 7 * DAY_SECONDS,
    cappedByEndpoint: false,
  })
  assert.deepEqual(computeGrantExpiryUnix(nowUnix, farValidUntil, 30), {
    expiresAtUnix: nowUnix + 30 * DAY_SECONDS,
    cappedByEndpoint: false,
  })

  const shortValidUntil = nowUnix + 5 * DAY_SECONDS
  assert.deepEqual(computeGrantExpiryUnix(nowUnix, shortValidUntil, 14), {
    expiresAtUnix: shortValidUntil,
    cappedByEndpoint: true,
  })
  assert.deepEqual(computeGrantExpiryUnix(nowUnix, shortValidUntil, 1), {
    expiresAtUnix: nowUnix + DAY_SECONDS,
    cappedByEndpoint: false,
  })

  assert.equal(computeGrantExpiryUnix(nowUnix, nowUnix, 1), null)
  assert.equal(computeGrantExpiryUnix(nowUnix, farValidUntil, 0), null)
  assert.equal(computeGrantExpiryUnix(nowUnix, farValidUntil, 31), null)
  assert.equal(computeGrantExpiryUnix(nowUnix, farValidUntil, 7.5), null)
})

test("endpoint, activation, grant, and revoke payload builders enforce backend invariants", () => {
  const draft = emptyEndpointDraft(nowUnix)
  assert.equal(buildEndpointPayload(1, draft, nowUnix).ok, false)

  const valid = buildEndpointPayload(1, {
    ...draft,
    endpointId: "partner-mcp-1",
    clientId: "partner-client-id",
    issuer: "https://auth.partner.example.test",
    audience: "https://api.lumiere.example.test/mcp",
    placementGeneration: "2",
    validUntilDate: "2026-07-01",
    zeroRetention: true,
    expectedRevision: 0,
  }, nowUnix)
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.deepEqual(valid.payload, {
      companyId: 1,
      endpointId: "partner-mcp-1",
      expectedRevision: 0,
      issuer: "https://auth.partner.example.test",
      audience: "https://api.lumiere.example.test/mcp",
      clientId: "partner-client-id",
      placementGeneration: 2,
      validUntilUnix: parseValidUntilDateUnix("2026-07-01", nowUnix)!,
      zeroRetention: true,
    })
  }

  assert.equal(parseValidUntilDateUnix("2026-02-30", nowUnix), null)
  assert.equal(parseValidUntilDateUnix("2026-03-01", nowUnix), null)
  assert.equal(parseValidUntilDateUnix("2027-06-01", nowUnix), null)

  const state = readConsentState(makePayload(), scope)!
  const ep = state.endpoints[0]!
  assert.equal(isEndpointExpired(ep, nowUnix), false)
  assert.equal(draftFromEndpoint(ep).expectedRevision, 2)
  assert.deepEqual(buildActivationPayload(1, ep, false, nowUnix), {
    companyId: 1,
    endpointId: ep.endpointId,
    expectedRevision: 2,
    enabled: false,
  })
  assert.equal(
    buildActivationPayload(1, { ...ep, validUntilUnix: nowUnix - 10 }, true, nowUnix),
    null,
  )
  assert.deepEqual(buildGrantPayload(1, ep, 14, nowUnix), {
    companyId: 1,
    endpointId: ep.endpointId,
    endpointRevision: 2,
    expectedRevision: 1,
    expiresAtUnix: nowUnix + 14 * DAY_SECONDS,
    revoke: false,
  })
  assert.equal(buildGrantPayload(1, { ...ep, enabled: false }, 7, nowUnix), null)
  assert.deepEqual(buildRevokePayload(1, { ...ep, enabled: false }), {
    companyId: 1,
    endpointId: ep.endpointId,
    endpointRevision: 2,
    expectedRevision: 1,
    expiresAtUnix: ep.grant!.expiresAtUnix,
    revoke: true,
  })
  assert.equal(buildRevokePayload(1, { ...ep, grant: null }), null)
  assert.match(formatUnixUtc(nowUnix).display, /^2026-03-31 23:33 UTC$/)
})
