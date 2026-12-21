import assert from "node:assert/strict"
import test from "node:test"

import {
  DEFAULT_PROVIDER_CAPABILITIES,
  findProviderCapability,
  getSupportedProvidersForMarketCurrency,
  projectVisibleProviderActions,
  supportsMarketCurrency,
  validateProviderOperation,
} from "./provider-capabilities"

test("PAY-05: market and currency matrix matches MTN, Airtel Money, and M-Pesa", () => {
  const mtn = findProviderCapability("mtn_momo")
  const airtel = findProviderCapability("airtel_money")
  const mpesa = findProviderCapability("mpesa")
  assert.ok(mtn && airtel && mpesa)

  assert.equal(supportsMarketCurrency(mtn, "RW", "RWF", false), true)
  assert.equal(supportsMarketCurrency(mtn, "RW", "EUR", true), true)
  assert.equal(supportsMarketCurrency(mtn, "RW", "EUR", false), false)
  assert.equal(supportsMarketCurrency(mtn, "KE", "KES", true), false)

  assert.equal(supportsMarketCurrency(airtel, "RW", "RWF", false), true)
  assert.equal(supportsMarketCurrency(airtel, "KE", "KES", false), true)
  assert.equal(supportsMarketCurrency(airtel, "ZM", "ZMW", false), true)
  assert.equal(supportsMarketCurrency(airtel, "RW", "KES", false), false)
  assert.equal(supportsMarketCurrency(airtel, "ZA", "ZAR", true), false)

  assert.equal(supportsMarketCurrency(mpesa, "KE", "KES", false), true)
  assert.equal(supportsMarketCurrency(mpesa, "TZ", "TZS", false), true)
  assert.equal(supportsMarketCurrency(mpesa, "KE", "TZS", false), false)
  assert.equal(supportsMarketCurrency(mpesa, "RW", "RWF", true), false)
})

test("PAY-05: unsupported operations and gated live actions are rejected fail-closed and hidden in UI", () => {
  const airtel = findProviderCapability("airtel_money")
  const mpesa = findProviderCapability("mpesa")
  assert.ok(airtel && mpesa)

  // Airtel Money live collection & live payout are gated off by default.
  const airtelLive = validateProviderOperation(airtel, {
    market: "RW",
    currency: "RWF",
    operation: "collection_live",
  })
  assert.equal(airtelLive.ok, false)
  if (!airtelLive.ok) assert.equal(airtelLive.code, "live_gate_blocked")

  // UI projection for Airtel RW/RWF hides collection_live and payout_live.
  const airtelProjection = projectVisibleProviderActions(airtel, "RW", "RWF", false)
  assert.equal(airtelProjection.visibleActions.includes("collection_sandbox"), true)
  assert.equal(airtelProjection.visibleActions.includes("collection_live"), false)
  assert.equal(airtelProjection.visibleActions.includes("payout_live"), false)
  assert.equal(airtelProjection.hiddenActions.includes("collection_live"), true)
  assert.equal(airtelProjection.hiddenActions.includes("payout_live"), true)

  // UI projection for M-Pesa on unsupported market RW/RWF hides EVERY operation.
  const mpesaUnsupported = projectVisibleProviderActions(mpesa, "RW", "RWF", true)
  assert.deepEqual(mpesaUnsupported.visibleActions, [])

  // Provider filtering by market/currency excludes incompatible adapters.
  const keProviders = getSupportedProvidersForMarketCurrency("KE", "KES", true, DEFAULT_PROVIDER_CAPABILITIES)
  assert.deepEqual(
    keProviders.map((p) => p.provider),
    ["airtel_money", "mpesa"],
  )
  const rwLiveProviders = getSupportedProvidersForMarketCurrency("RW", "RWF", false, DEFAULT_PROVIDER_CAPABILITIES)
  assert.deepEqual(
    rwLiveProviders.map((p) => p.provider),
    ["mtn_momo", "airtel_money"],
  )
})
