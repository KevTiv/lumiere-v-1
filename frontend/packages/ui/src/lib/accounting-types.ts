// Minimal local types matching the SpacetimeDB-generated shapes used by accounting components.
// The real types from @lumiere/stdb are structurally compatible (duck typing).

export interface Timestamp {
  microsSinceUnixEpoch: bigint
}

export interface AccountMove {
  id: bigint | number | string
  /** Read projections must retain explicit scope; missing scope is not the active company. */
  organizationId?: bigint | number | string
  companyId?: bigint | number | string
  currencyId?: bigint | number | string
  name?: string | null
  /** Generated projection tags, with string and SATS support at the presentation boundary. */
  state?: unknown
  paymentState?: unknown
  moveType?: unknown
  amountTotal?: number
  amountResidual?: number
  amountUntaxed?: number
  amountTax?: number
  invoiceDate?: Timestamp | null
  invoiceDateDue?: Timestamp | null
  invoicePartnerDisplayName?: string | null
  partnerId?: unknown
  ref?: string | null
  ref_?: string | null
  invoiceOrigin?: string | null
  createDate?: Timestamp | null
  date?: Timestamp | null
}

export interface AccountAccount {
  id: bigint | number | string
  code?: string
  name?: string
  internalGroup?: unknown  // stringified: "Asset" | "Liability" | "Equity" | "Income" | "Expense"
  isBankAccount?: boolean
  used?: boolean
  deprecated?: boolean
  openingBalance?: number
}

export interface CreateAccountMoveParams {
  moveType?: unknown
  invoicePartnerDisplayName?: string | null
  amountUntaxed?: number
  amountTax?: number
  amountTotal?: number
  amountResidual?: number
  metadata?: string | null
  [key: string]: unknown
}
