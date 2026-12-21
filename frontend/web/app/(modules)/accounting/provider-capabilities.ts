/**
 * PAY-05: Mobile-money provider capabilities, market/currency matrix, and UI projection.
 *
 * Keeps unsupported markets, currencies, and unapproved live/payout operations
 * rejected fail-closed and hidden from operator action menus.
 */

export type MobileMoneyProviderCode = "mtn_momo" | "airtel_money" | "mpesa"

export type ProviderOperation =
  | "collection_sandbox"
  | "collection_live"
  | "status_inquiry"
  | "signed_callback"
  | "payout_sandbox"
  | "payout_live"

export interface MarketCurrencyPair {
  readonly market: string
  readonly currency: string
  readonly sandboxOnly: boolean
}

export interface ProviderCapabilityDescriptor {
  readonly provider: MobileMoneyProviderCode
  readonly storageKey: string
  readonly stdbProviderCode: "Mtn" | "Airtel" | "Mpesa"
  readonly displayName: string
  readonly supportedMarkets: readonly string[]
  readonly supportedCurrencies: readonly string[]
  readonly supportedPairs: readonly MarketCurrencyPair[]
  readonly collectionsSupported: boolean
  readonly statusInquirySupported: boolean
  readonly signedCallbacksSupported: boolean
  readonly payoutsSandboxSupported: boolean
  readonly payoutsLiveEnabled: boolean
  readonly liveExecutionEnabled: boolean
  readonly liveFieldTestRequired: boolean
  readonly liveGateEnvVar: string
}

export interface ProviderActionProjection {
  readonly provider: MobileMoneyProviderCode
  readonly displayName: string
  readonly visibleActions: readonly ProviderOperation[]
  readonly hiddenActions: readonly ProviderOperation[]
  readonly liveGateNotice: string | null
}

export type ProviderValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "unsupported_market_currency" | "live_gate_blocked" | "unsupported_operation"; readonly message: string }

/**
 * Default client-side capability catalog (matches backend `api-server/src/mobile_money/providers.rs`).
 * Live flags default OFF until backend `/v1/payments/mobile-money/capabilities` reports live readiness.
 */
export const DEFAULT_PROVIDER_CAPABILITIES: readonly ProviderCapabilityDescriptor[] = [
  {
    provider: "mtn_momo",
    storageKey: "mtn_momo",
    stdbProviderCode: "Mtn",
    displayName: "MTN MoMo",
    supportedMarkets: ["RW", "UG", "GH", "CM", "ZA"],
    supportedCurrencies: ["RWF", "UGX", "GHS", "XAF", "ZAR"],
    supportedPairs: [
      { market: "RW", currency: "RWF", sandboxOnly: false },
      { market: "UG", currency: "UGX", sandboxOnly: false },
      { market: "GH", currency: "GHS", sandboxOnly: false },
      { market: "CM", currency: "XAF", sandboxOnly: false },
      { market: "ZA", currency: "ZAR", sandboxOnly: false },
      { market: "RW", currency: "EUR", sandboxOnly: true },
      { market: "UG", currency: "EUR", sandboxOnly: true },
      { market: "GH", currency: "EUR", sandboxOnly: true },
      { market: "CM", currency: "EUR", sandboxOnly: true },
      { market: "ZA", currency: "EUR", sandboxOnly: true },
    ],
    collectionsSupported: true,
    statusInquirySupported: true,
    signedCallbacksSupported: true,
    payoutsSandboxSupported: true,
    payoutsLiveEnabled: false,
    liveExecutionEnabled: false,
    liveFieldTestRequired: true,
    liveGateEnvVar: "LUMIERE_MOMO_LIVE_COLLECTION_ENABLED",
  },
  {
    provider: "airtel_money",
    storageKey: "airtel_money",
    stdbProviderCode: "Airtel",
    displayName: "Airtel Money",
    supportedMarkets: ["RW", "UG", "KE", "TZ", "ZM"],
    supportedCurrencies: ["RWF", "UGX", "KES", "TZS", "ZMW"],
    supportedPairs: [
      { market: "RW", currency: "RWF", sandboxOnly: false },
      { market: "UG", currency: "UGX", sandboxOnly: false },
      { market: "KE", currency: "KES", sandboxOnly: false },
      { market: "TZ", currency: "TZS", sandboxOnly: false },
      { market: "ZM", currency: "ZMW", sandboxOnly: false },
    ],
    collectionsSupported: true,
    statusInquirySupported: true,
    signedCallbacksSupported: true,
    payoutsSandboxSupported: true,
    payoutsLiveEnabled: false,
    liveExecutionEnabled: false,
    liveFieldTestRequired: true,
    liveGateEnvVar: "LUMIERE_AIRTEL_LIVE_COLLECTION_ENABLED",
  },
  {
    provider: "mpesa",
    storageKey: "mpesa_daraja",
    stdbProviderCode: "Mpesa",
    displayName: "M-Pesa",
    supportedMarkets: ["KE", "TZ"],
    supportedCurrencies: ["KES", "TZS"],
    supportedPairs: [
      { market: "KE", currency: "KES", sandboxOnly: false },
      { market: "TZ", currency: "TZS", sandboxOnly: false },
    ],
    collectionsSupported: true,
    statusInquirySupported: true,
    signedCallbacksSupported: true,
    payoutsSandboxSupported: true,
    payoutsLiveEnabled: false,
    liveExecutionEnabled: false,
    liveFieldTestRequired: true,
    liveGateEnvVar: "LUMIERE_MPESA_LIVE_COLLECTION_ENABLED",
  },
] as const

export function findProviderCapability(
  provider: MobileMoneyProviderCode,
  catalog: readonly ProviderCapabilityDescriptor[] = DEFAULT_PROVIDER_CAPABILITIES,
): ProviderCapabilityDescriptor | undefined {
  return catalog.find((entry) => entry.provider === provider)
}

export function supportsMarketCurrency(
  descriptor: ProviderCapabilityDescriptor,
  market: string,
  currency: string,
  sandbox: boolean,
): boolean {
  const m = market.trim().toUpperCase()
  const c = currency.trim().toUpperCase()
  return descriptor.supportedPairs.some(
    (pair) => pair.market === m && pair.currency === c && (sandbox || !pair.sandboxOnly),
  )
}

export function validateProviderOperation(
  descriptor: ProviderCapabilityDescriptor,
  params: {
    readonly market: string
    readonly currency: string
    readonly operation: ProviderOperation
    readonly liveFieldTestRecorded?: boolean
  },
): ProviderValidationResult {
  const isSandbox =
    params.operation === "collection_sandbox" ||
    params.operation === "payout_sandbox" ||
    params.operation === "status_inquiry" ||
    params.operation === "signed_callback"

  if (!supportsMarketCurrency(descriptor, params.market, params.currency, isSandbox)) {
    return {
      ok: false,
      code: "unsupported_market_currency",
      message: `${descriptor.displayName} does not support ${params.market.trim().toUpperCase()}/${params.currency.trim().toUpperCase()} for ${params.operation}.`,
    }
  }

  switch (params.operation) {
    case "collection_sandbox":
      return descriptor.collectionsSupported
        ? { ok: true }
        : { ok: false, code: "unsupported_operation", message: `${descriptor.displayName} collections are unavailable.` }
    case "collection_live":
      if (!descriptor.collectionsSupported) {
        return { ok: false, code: "unsupported_operation", message: `${descriptor.displayName} collections are unavailable.` }
      }
      if (!descriptor.liveExecutionEnabled) {
        return {
          ok: false,
          code: "live_gate_blocked",
          message: `${descriptor.displayName} live execution is gated off by default (${descriptor.liveGateEnvVar}).`,
        }
      }
      if (descriptor.liveFieldTestRequired && !params.liveFieldTestRecorded) {
        return {
          ok: false,
          code: "live_gate_blocked",
          message: `${descriptor.displayName} live execution requires recorded field-test authorization.`,
        }
      }
      return { ok: true }
    case "status_inquiry":
      return descriptor.statusInquirySupported
        ? { ok: true }
        : { ok: false, code: "unsupported_operation", message: `${descriptor.displayName} status inquiry is unavailable.` }
    case "signed_callback":
      return descriptor.signedCallbacksSupported
        ? { ok: true }
        : { ok: false, code: "unsupported_operation", message: `${descriptor.displayName} signed callbacks are unavailable.` }
    case "payout_sandbox":
      return descriptor.payoutsSandboxSupported
        ? { ok: true }
        : { ok: false, code: "unsupported_operation", message: `${descriptor.displayName} sandbox payouts are unavailable.` }
    case "payout_live":
      if (!descriptor.payoutsLiveEnabled || !descriptor.liveExecutionEnabled) {
        return {
          ok: false,
          code: "live_gate_blocked",
          message: `${descriptor.displayName} live payouts are gated off until separately authorized.`,
        }
      }
      if (descriptor.liveFieldTestRequired && !params.liveFieldTestRecorded) {
        return {
          ok: false,
          code: "live_gate_blocked",
          message: `${descriptor.displayName} live payouts require recorded field-test authorization.`,
        }
      }
      return { ok: true }
  }
}

const ALL_OPERATIONS: readonly ProviderOperation[] = [
  "collection_sandbox",
  "collection_live",
  "status_inquiry",
  "signed_callback",
  "payout_sandbox",
  "payout_live",
]

/**
 * Project only supported operations into UI controls for a specific `(market, currency)`
 * so unsupported markets/currencies and gated-off live actions are hidden in UI.
 */
export function projectVisibleProviderActions(
  descriptor: ProviderCapabilityDescriptor,
  market: string,
  currency: string,
  liveFieldTestRecorded = false,
): ProviderActionProjection {
  const visibleActions: ProviderOperation[] = []
  const hiddenActions: ProviderOperation[] = []

  for (const operation of ALL_OPERATIONS) {
    const check = validateProviderOperation(descriptor, {
      market,
      currency,
      operation,
      liveFieldTestRecorded,
    })
    if (check.ok) {
      visibleActions.push(operation)
    } else {
      hiddenActions.push(operation)
    }
  }

  const liveGateNotice = descriptor.liveExecutionEnabled
    ? descriptor.liveFieldTestRequired && !liveFieldTestRecorded
      ? `${descriptor.displayName} live traffic requires recorded field-test authorization.`
      : null
    : `${descriptor.displayName} live execution is gated off by default (${descriptor.liveGateEnvVar}).`

  return {
    provider: descriptor.provider,
    displayName: descriptor.displayName,
    visibleActions,
    hiddenActions,
    liveGateNotice,
  }
}

/**
 * Return only providers that support the given `(market, currency)` pair.
 */
export function getSupportedProvidersForMarketCurrency(
  market: string,
  currency: string,
  sandbox: boolean,
  catalog: readonly ProviderCapabilityDescriptor[] = DEFAULT_PROVIDER_CAPABILITIES,
): readonly ProviderCapabilityDescriptor[] {
  return catalog.filter((entry) => supportsMarketCurrency(entry, market, currency, sandbox))
}
