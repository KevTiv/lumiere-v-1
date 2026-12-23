import assert from "node:assert/strict"
import test from "node:test"
import { changeProfile, listProfiles, readProfile, sections } from "./source-profiles-client"

const scope = { organizationId: 7, companyId: 4097, identity: "a".repeat(64) }
const company = { organizationId: "7", companyId: "4097" }
const profile = { profileId: "1".repeat(32), revision: 2, role: "recipient" as const }
const path = "/api/import-source-profiles/" + profile.profileId
const pinned = {
  ...company,
  profileId: profile.profileId,
  revision: profile.revision,
  reviewToken: "c".repeat(64),
}
const fields = ["sale_amount", "product_label"]
const assignment = {
  ...pinned,
  fields,
  rows: [{ sale_amount: "14", product_label: "Restricted sample" }, { product_label: null }],
  commands: ["inspect", "request_review"],
}
const pending = {
  requestId: "2".repeat(32),
  status: "requested",
  reason: "amount",
  fields: ["sale_amount"],
  rows: [{ row: 1, proposal: { sale_amount: "14" } }],
}
const inbox = { ...pinned, canReview: false, requests: [pending] }
const signal = new AbortController().signal
const fake =
  (detail: unknown = assignment, box: unknown = inbox): typeof fetch =>
  async (input, init) => {
    assert.equal(init?.cache, "no-store")
    assert.equal(init?.method, "GET")
    return Response.json(String(input).includes("/requests?") ? box : detail)
  }

test("a profile list and projection must belong to this organization, company, revision and grant", async () => {
  const listing = { ...company, canPublish: false, profiles: [profile] }
  assert.equal(
    (await listProfiles(fake(listing), scope, signal)).profiles[0].profileId,
    profile.profileId,
  )
  await assert.rejects(listProfiles(fake({ ...listing, organizationId: "8" }), scope, signal))
  for (const changed of [
    { companyId: "4098" },
    { revision: 3 },
    { reviewToken: "f".repeat(64) },
    { rows: [{ source_cells: "private" }] },
    { rows: [{ sale_amount: "14", cost_price: "12" }] },
  ]) {
    await assert.rejects(readProfile(fake({ ...assignment, ...changed }), scope, profile, signal))
  }
  await assert.rejects(
    readProfile(fake(assignment, { ...inbox, canReview: true }), scope, profile, signal),
  )
  await assert.rejects(
    readProfile(
      fake(assignment, {
        ...inbox,
        requests: [{ ...pending, rows: [{ row: 1, proposal: { sale_amount: "20" } }] }],
      }),
      scope,
      profile,
      signal,
    ),
  )
})

test("recipient requests contain only current projected field names, one-based row positions and a reason", async () => {
  const view = await readProfile(fake(), scope, profile, signal)
  const edit = {
    action: "request" as const,
    inbox: view,
    reason: "amount",
    fields: ["product_label"],
    rows: [1, 2],
  }
  let count = 0
  const send: typeof fetch = async (input, init) => {
    count++
    assert.equal(input, path + "/requests")
    assert.equal(init?.method, "POST")
    const body = JSON.parse(String(init?.body))
    assert.match(body.requestId, /^[0-9a-f]{32}$/)
    assert.deepEqual(body, {
      companyId: 4097,
      revision: 2,
      requestId: body.requestId,
      reviewToken: pinned.reviewToken,
      fields: edit.fields,
      rows: edit.rows,
      reason: "amount",
    })
    return Response.json({ requestId: body.requestId, status: "requested" })
  }
  await changeProfile(send, scope, edit)
  for (const patch of [
    { rows: [0] },
    { rows: [3] },
    { rows: [1, 1] },
    { fields: ["cost_price"] },
    { fields: ["sale_amount"] },
    { reason: "merge" },
  ]) {
    await assert.rejects(changeProfile(send, scope, { ...edit, ...patch }))
  }
  await assert.rejects(
    changeProfile(send, scope, {
      action: "review",
      inbox: view,
      requestId: pending.requestId,
      decision: "acknowledge",
    }),
  )
  assert.equal(count, 1)
})

test("only an open request on the publisher's inbox can be acknowledged or returned", async () => {
  const assigned = { ...profile, role: "reviewer" as const }
  const view = await readProfile(fake(null, { ...inbox, canReview: true }), scope, assigned, signal)
  assert.equal(view.detail, undefined)
  const edit = {
    action: "review" as const,
    inbox: view,
    requestId: pending.requestId,
    decision: "return_for_revision" as const,
  }
  let count = 0
  const send: typeof fetch = async (input, init) => {
    count++
    assert.equal(input, path + "/requests/" + pending.requestId + "/review")
    assert.deepEqual(JSON.parse(String(init?.body)), {
      companyId: 4097,
      revision: 2,
      reviewToken: pinned.reviewToken,
      decision: edit.decision,
    })
    return Response.json({ requestId: pending.requestId, status: edit.decision })
  }
  await changeProfile(send, scope, edit)
  await assert.rejects(changeProfile(send, scope, { ...edit, requestId: "b".repeat(32) }))
  await assert.rejects(changeProfile(send, { ...scope, companyId: 4098 }, edit))
  await assert.rejects(changeProfile(send, scope, { ...edit, inbox: { ...view, requests: [] } }))
  assert.equal(count, 1)
})

test("publish pins a supported recipe section, visible fields, scope, recipient and expiry, then revokes the exact revision", async () => {
  const section = {
    key: "shop",
    firstRecord: 2,
    lastRecord: 10,
    headerRecord: 1,
    targetEntity: "source_observation",
    expectedHeaders: [
      "shop",
      "sale_date",
      "product_label",
      "currency_code",
      "sold_quantity",
      "sale_unit_price",
      "Amount",
      "source_cells",
    ],
    headerMap: { Amount: "sale_amount" },
  }
  const recipe = {
    companyId: "4097",
    key: "sales",
    name: "Sample",
    version: 2,
    sha256: "e".repeat(64),
    createdAt: "2026-01-01",
    slots: [
      { key: "source-2", format: "csv", label: "sales.csv", options: { sections: [section] } },
    ],
  }
  const [picked] = await sections(fake({ recipes: [recipe] }), scope, signal)
  assert.ok(picked.fields.includes("sale_amount"))
  assert.ok(!picked.fields.includes("source_cells"))
  const sales = {
    shop: "Sample",
    from: "2026-01-01",
    toExclusive: "2026-02-01",
    currency: "RWF",
    locale: "rw-RW",
    unit: "kg",
    coverage: "incremental",
  }
  const edit = {
    action: "publish" as const,
    section: picked,
    recipient: "d".repeat(64),
    fields,
    sales,
    expiresAt: "2099-01-01T00:00:00Z",
  }
  let count = 0
  const send: typeof fetch = async (input, init) => {
    count++
    assert.equal(input, "/api/import-source-profiles")
    const body = JSON.parse(String(init?.body))
    if (count === 1) {
      assert.deepEqual(body.command, {
        action: "publish",
        recipeKey: "sales",
        recipeVersion: 2,
        sourceOrdinal: 1,
        sectionKey: "shop",
        fields,
        recipient: edit.recipient,
        expiresAt: edit.expiresAt,
        sales,
      })
      assert.equal(body.expectedRevision, 0)
    } else {
      assert.deepEqual(body, {
        companyId: 4097,
        profileId: profile.profileId,
        expectedRevision: 2,
        command: { action: "revoke" },
      })
    }
    return Response.json({
      companyId: "4097",
      profileId: body.profileId,
      revision: body.expectedRevision + 1,
      revoked: count === 2,
    })
  }
  await changeProfile(send, scope, edit)
  await assert.rejects(changeProfile(send, scope, { ...edit, fields: ["cost_price"] }))
  await assert.rejects(
    changeProfile(send, scope, { ...edit, sales: { ...sales, toExclusive: sales.from } }),
  )
  await assert.rejects(changeProfile(send, scope, { action: "revoke", profile }))
  await changeProfile(send, scope, { action: "revoke", profile: { ...profile, role: "reviewer" } })
  assert.equal(count, 2)
})
