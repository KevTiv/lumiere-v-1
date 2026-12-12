import test from "node:test"
import assert from "node:assert/strict"
import { attemptKey, readAttempt, resolveStockDraft, reviewDigest } from "./stock-draft-attempt"
import {
  estimatedDelivery,
  reviewStockOption,
  stockMinimum,
  supplierOptions,
  transferOptions,
  type SourcingRequest,
} from "./supply-options-model"

const scope = { organizationId: "7", companyId: "11" }
const item = { ...scope, productId: "41", productVariantId: null, lotId: null, ownerId: null }
const donor = {
  ...item,
  id: "82",
  locationId: "20",
  quantity: 7,
  availableQuantity: 6,
  reservedQuantity: 1,
  isOutdated: false,
}
const request: SourcingRequest = {
  input: {
    organizationId: 7n,
    companyId: 11n,
    productId: "41",
    locationId: "10",
    uomId: "13",
    tracking: "none",
    today: "2026-12-12",
    dueDate: "2026-12-15",
    quantity: 12,
    quants: [donor],
    moves: [],
  },
  shortfall: 4,
}
const warehouse = { ...scope, active: true, whQcStockLocId: null }
const sources = {
  warehouses: [
    { ...warehouse, id: "1", lotStockId: "10", resupplyWhIds: ["2"] },
    { ...warehouse, id: "2", lotStockId: "20" },
  ],
  locations: [{ ...scope, id: "20", name: "Remera", active: true, usage: "internal", scrapLocation: false }],
  rules: [{ ...scope, id: "33", active: true, productId: "41", locationId: "20", productMinQty: 2 }],
}
const product = { ...scope, id: "41", purchaseOk: true, uomPoId: "13", uomId: "13" }
const vendor = { ...scope, id: "9007199254740993", isVendor: true, name: "Valley Feeds" }
const offer = {
  ...scope,
  id: "7",
  productTmplId: "41",
  productId: null,
  isActive: true,
  price: 28500,
  currencyId: "2",
  partnerId: vendor.id,
  minQty: 2,
  delay: 1,
  dateStart: null,
  dateEnd: null,
}
const suppliers = {
  products: [product],
  contacts: [vendor],
  currencies: [{ id: "2", code: "RWF" }],
  suppliers: [offer],
}

test("working days skip weekends and reject invalid dates and negative delays", () => {
  assert.equal(estimatedDelivery("2026-12-11", 1), "2026-12-14")
  assert.equal(estimatedDelivery("2026-12-12", 4), "2026-12-17")
  assert.equal(estimatedDelivery("2026-12-13", 6), "2026-12-21")
  assert.equal(estimatedDelivery("2026-12-15", 0), "2026-12-15")
  assert.equal(estimatedDelivery("2026-02-29", 1), null)
  assert.equal(estimatedDelivery("2026-12-12", -1), null)
})

test("compare extended prices for the same unit and flag the cheaper unit arriving too late", () => {
  const results = supplierOptions(request, {
    ...suppliers,
    suppliers: [
      { ...offer, id: "9", delay: 4, price: 26000, minQty: 10 },
      { ...offer, companyId: null },
    ],
  })
  assert.deepEqual(
    results.map(({ quantity, total, arrival }) => [quantity, total, arrival]),
    [
      [4, 114000, "2026-12-14"],
      [10, 260000, "2026-12-17"],
    ],
  )
  assert.equal(results[0]?.vendorId, vendor.id)
})

test("cross-company, inactive, redacted, expired or unconvertible offers cannot provide prices", () => {
  for (const change of [
    { companyId: "22" },
    { companyId: undefined },
    { price: null },
    { price: -1 },
    { isActive: false },
    { dateStart: "2026-12-13" },
    { dateEnd: "2026-12-11" },
    { dateEnd: undefined },
    { productId: "42" },
    { productTmplId: null },
    { currencyId: "3" },
    { organizationId: "9" },
    { minQty: NaN },
  ]) {
    assert.deepEqual(supplierOptions(request, { ...suppliers, suppliers: [{ ...offer, ...change }] }), [])
  }
  assert.deepEqual(supplierOptions(request, { ...suppliers, contacts: [{ ...vendor, companyId: "22" }] }), [])
  assert.deepEqual(supplierOptions(request, { ...suppliers, products: [{ ...product, uomPoId: "12" }] }), [])
  assert.deepEqual(supplierOptions({ ...request, shortfall: 0 }, suppliers), [])
})

test("only active, verified minimums for the same product, location and company apply", () => {
  const rule = { ...sources.rules[0]!, locationId: request.input.locationId }
  const minimum = (change: Record<string, unknown>) => stockMinimum(request.input, [{ ...rule, ...change }])
  assert.equal(stockMinimum(request.input, []), 0)
  assert.equal(stockMinimum(request.input, [rule, { ...rule, id: "34", productMinQty: 4 }]), 4)
  assert.equal(minimum({ active: false }), 0)
  assert.equal(minimum({ companyId: "22" }), 0)
  assert.equal(minimum({ organizationId: "8" }), 0)
  assert.equal(minimum({ productId: "42" }), 0)
  assert.equal(minimum({ locationId: "20" }), 0)
  assert.equal(minimum({ active: undefined }), null)
  assert.equal(minimum({ id: undefined }), null)
  for (const invalid of [-1, NaN, Infinity, undefined, "5"]) {
    assert.equal(minimum({ productMinQty: invalid }), null)
  }
})

test("a transfer protects the donor minimum and existing commitments on its actual route", () => {
  assert.equal(transferOptions(request, sources)[0]?.quantity, 4)
  assert.equal(transferOptions({ ...request, shortfall: 5 }, sources)[0]?.remaining, 1)
  assert.deepEqual(
    transferOptions(request, {
      ...sources,
      warehouses: [{ ...sources.warehouses[0], resupplyWhIds: [] }, sources.warehouses[1]!],
    }),
    [],
  )
  assert.deepEqual(
    transferOptions(request, { ...sources, locations: [{ ...sources.locations[0], scrapLocation: true }] }),
    [],
  )
  assert.deepEqual(
    transferOptions(request, { ...sources, rules: [{ ...sources.rules[0], productMinQty: undefined }] }),
    [],
  )
  const move = {
    ...item,
    id: "51",
    locationId: "20",
    locationDestId: "21",
    state: "confirmed",
    isDone: false,
    isBlocked: false,
    scrapped: false,
    productUom: "13",
    productUomQty: 2,
    quantityDone: 0,
    pickingId: null,
    dateExpected: "2026-12-15",
  }
  const input = { ...request.input, moves: [move] }
  assert.equal(transferOptions({ ...request, input }, sources)[0]?.quantity, 2)
  const reserved = {
    ...input,
    moves: [{ ...move, pickingId: "9", state: "assigned", productUomQty: 1 }],
    pickings: [
      {
        ...scope,
        id: "9",
        pickingCode: "internal",
        state: "assigned",
        locationId: "20",
        locationDestId: "21",
        scheduledDate: null,
      },
    ],
  }
  assert.equal(transferOptions({ ...request, input: reserved }, sources)[0]?.quantity, 4)
})

test("purchase approval carries the selected terms and exact identifiers, without leaking rows", () => {
  const requestWithVariant = { ...request, input: { ...request.input, variantId: "9007199254740995" } }
  const [picked, late] = supplierOptions(requestWithVariant, {
    ...suppliers,
    suppliers: [offer, { ...offer, id: "9", delay: 4, minQty: 10, price: 26000 }],
  })
  assert.ok(picked && late)
  assert.equal(reviewStockOption(requestWithVariant, late), null)
  const review = reviewStockOption(requestWithVariant, picked)
  assert.deepEqual(review, {
    productId: "41",
    variantId: "9007199254740995",
    uomId: "13",
    locationId: "10",
    today: "2026-12-12",
    dueDate: "2026-12-15",
    quantity: 12,
    shortfall: 4,
    draftQuantity: 4,
    arrival: "2026-12-14",
    source: {
      kind: "purchase",
      offerId: "7",
      vendorId: vendor.id,
      currencyId: "2",
      unitPrice: 28500,
      minimum: 2,
    },
  })
  const later = { ...request, input: { ...request.input, dueDate: "2026-12-18" } }
  assert.equal(reviewStockOption(later, late)?.draftQuantity, 10)
})

test("a reduced donor balance requires review of the remaining bag", async () => {
  const previous = reviewStockOption(request, transferOptions(request, sources)[0]!)
  assert.ok(previous)
  const changed = {
    ...request,
    input: { ...request.input, quants: [{ ...donor, quantity: 6, availableQuantity: 5 }] },
  }
  const option = transferOptions(changed, sources)[0]!
  assert.equal(option.remaining, 1)
  const current = reviewStockOption(changed, option)
  assert.ok(current)
  assert.deepEqual(current.source, {
    kind: "transfer",
    locationId: "20",
    minimum: 2,
    available: 5,
    committed: 0,
  })
  assert.equal(current.draftQuantity, 3)
  assert.equal(current.variantId, null)
  assert.notEqual(await reviewDigest(previous), await reviewDigest(current))
})

test("a lost response resolves to the same draft before retry, even after reloading", async () => {
  const review = reviewStockOption(request, supplierOptions(request, suppliers)[0]!)!
  const digest = await reviewDigest(review)
  const attempt = { idempotencyKey: crypto.randomUUID(), kind: "purchase" as const, digest }
  const key = attemptKey(scope, "actor")
  assert.notEqual(key, attemptKey(scope, "other"))
  assert.notEqual(key, attemptKey({ ...scope, companyId: "12" }, "actor"))
  assert.notEqual(key, attemptKey({ ...scope, organizationId: "9" }, "actor"))
  const retained = JSON.stringify(attempt)
  assert.ok(!retained.includes(vendor.id))
  const restored = readAttempt({ getItem: () => retained }, key)!
  assert.deepEqual(restored, attempt)
  assert.throws(() => readAttempt({ getItem: () => "{}" }, key))
  const receipt = { id: "9007199254740997", kind: attempt.kind, idempotencyKey: attempt.idempotencyKey }
  const calls: string[] = []
  const transport = {
    create: async () => {
      calls.push("save")
      throw new Error("lost")
    },
    read: async (lookup: unknown) => {
      assert.deepEqual(lookup, { ...scope, idempotencyKey: attempt.idempotencyKey })
      calls.push("read")
      return receipt
    },
  }
  await assert.rejects(resolveStockDraft(scope, attempt, transport, { review, digest, retry: false }), /lost/)
  assert.deepEqual(await resolveStockDraft(scope, restored, transport), receipt)
  assert.deepEqual(
    await resolveStockDraft(scope, restored, transport, { review, digest, retry: true }),
    receipt,
  )
  assert.deepEqual(calls, ["save", "read", "read"])
})

test("only an explicit retry of the unchanged review can send the same key after a missing receipt", async () => {
  const review = reviewStockOption(request, transferOptions(request, sources)[0]!)!
  const digest = await reviewDigest(review)
  const attempt = { idempotencyKey: crypto.randomUUID(), kind: "transfer" as const, digest }
  const receipt = { id: "51", kind: attempt.kind, idempotencyKey: attempt.idempotencyKey }
  const calls: string[] = []
  const transport = {
    read: async () => {
      calls.push("read")
      return null
    },
    create: async (body: unknown) => {
      calls.push("save")
      assert.deepEqual(body, { ...scope, idempotencyKey: attempt.idempotencyKey, review })
      return receipt
    },
  }
  assert.equal(await resolveStockDraft(scope, attempt, transport), null)
  const changed = { ...review, dueDate: "2026-12-18" }
  assert.equal(
    await resolveStockDraft(scope, attempt, transport, {
      review: changed,
      digest: await reviewDigest(changed),
      retry: true,
    }),
    null,
  )
  const approval = { review, digest, retry: true }
  assert.deepEqual(await resolveStockDraft(scope, attempt, transport, approval), receipt)
  assert.deepEqual(calls, ["read", "read", "read", "save"])
  assert.equal(
    await resolveStockDraft(scope, attempt, transport, { ...approval, current: () => false }),
    null,
  )
  for (const mismatch of [
    { id: "0" },
    { id: "01" },
    { idempotencyKey: crypto.randomUUID() },
    { kind: "purchase" as const },
  ]) {
    const wrong = { ...transport, read: async () => ({ ...receipt, ...mismatch }) }
    await assert.rejects(resolveStockDraft(scope, attempt, wrong, approval), /Unverified/)
  }
  assert.equal(calls.filter((action) => action === "save").length, 1)
})
