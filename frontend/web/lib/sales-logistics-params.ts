/**
 * Maps Sales logistics / POS master forms to SpacetimeDB reducer params.
 */

import type {
  CreateDeliveryCarrierParams,
  CreateDeliveryPriceRuleParams,
  CreateLoyaltyProgramParams,
  CreatePaymentMethodParams,
  CreateShippingMethodParams,
} from '@lumiere/stdb/types'
import { finiteNumberFromForm, optionalTimestampFromForm } from "@lumiere/erp-shared/form-coercion"
import { recordIdFromForm } from "@lumiere/erp-shared/u64"
import { parseU64IdList } from "@/lib/id-list"

import { stdbParamsToJson } from '@/lib/stdb-params-json'

function parseStringList(raw: unknown): string[] {
  if (raw == null || raw === '') return []
  return String(raw)
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean)
}

function paymentMethodTypeFromForm(raw: unknown): CreatePaymentMethodParams['paymentMethodType'] {
  const t = String(raw ?? 'Cash')
  if (t === 'Bank') return { tag: 'Bank' }
  if (t === 'Card') return { tag: 'Card' }
  if (t === 'DigitalWallet') return { tag: 'DigitalWallet' }
  if (t === 'LoyaltyPoints') return { tag: 'LoyaltyPoints' }
  return { tag: 'Cash' }
}

export function toCreateDeliveryCarrierParams(
  formData: Record<string, unknown>,
): CreateDeliveryCarrierParams | null {
  const productId = recordIdFromForm(formData.productId)
  const currencyId = recordIdFromForm(formData.currencyId)
  if (productId == null || currencyId == null) return null
  const name = String(formData.name ?? '').trim()
  if (!name) return null

  return {
    name,
    productId,
    deliveryType: String(formData.deliveryType ?? 'fixed'),
    integrationLevel: String(formData.integrationLevel ?? 'rate'),
    invoicePolicy: String(formData.invoicePolicy ?? 'estimated'),
    countryIds: parseU64IdList(formData.countryIds),
    stateIds: parseU64IdList(formData.stateIds),
    zipPrefixIds: parseStringList(formData.zipPrefixIds),
    margin: finiteNumberFromForm(formData.margin, 0),
    freeOver: Boolean(formData.freeOver),
    amount: finiteNumberFromForm(formData.amount, 0),
    canGenerateReturn: Boolean(formData.canGenerateReturn),
    returnLabelOnDelivery: Boolean(formData.returnLabelOnDelivery),
    getReturnLabelFromPortal: Boolean(formData.getReturnLabelFromPortal),
    fixedCharge: finiteNumberFromForm(formData.fixedCharge, 0),
    fixedWeight: finiteNumberFromForm(formData.fixedWeight, 0),
    priceRuleIds: parseU64IdList(formData.priceRuleIds),
    shippingInsurance: finiteNumberFromForm(formData.shippingInsurance, 0),
    shippingInsuranceIsPercentage: Boolean(formData.shippingInsuranceIsPercentage),
    useDetailedDeliveryDescription: Boolean(formData.useDetailedDeliveryDescription),
    currencyId,
    metadata: undefined,
  }
}

export function toCreateDeliveryPriceRuleParams(
  formData: Record<string, unknown>,
): CreateDeliveryPriceRuleParams | null {
  const variable = String(formData.variable ?? '').trim()
  const operator = String(formData.operator ?? '<=').trim()
  if (!variable || !operator) return null

  return {
    variable,
    operator,
    maxValue: finiteNumberFromForm(formData.maxValue, 0),
    listBasePrice: finiteNumberFromForm(formData.listBasePrice, 0),
    listPrice: finiteNumberFromForm(formData.listPrice, 0),
    standardPrice: finiteNumberFromForm(formData.standardPrice, 0),
    metadata: undefined,
  }
}

export function toCreateShippingMethodParams(
  formData: Record<string, unknown>,
): CreateShippingMethodParams | null {
  const productId = recordIdFromForm(formData.productId)
  if (productId == null) return null
  const name = String(formData.name ?? '').trim()
  if (!name) return null

  return {
    name,
    provider: String(formData.provider ?? 'manual'),
    productId,
    deliveryType: String(formData.deliveryType ?? 'fixed'),
    integrationLevel: String(formData.integrationLevel ?? 'rate'),
    invoicePolicy: String(formData.invoicePolicy ?? 'estimated'),
    fixedPrice: finiteNumberFromForm(formData.fixedPrice, 0),
    margin: finiteNumberFromForm(formData.margin, 0),
    freeOver: Boolean(formData.freeOver),
    amount: finiteNumberFromForm(formData.amount, 0),
    metadata: undefined,
  }
}

export function toCreatePaymentMethodParams(
  formData: Record<string, unknown>,
): CreatePaymentMethodParams | null {
  const name = String(formData.name ?? '').trim()
  if (!name) return null

  const receivableAccountId = recordIdFromForm(formData.receivableAccountId)
  const outstandingAccountId = recordIdFromForm(formData.outstandingAccountId)
  const journalId = recordIdFromForm(formData.journalId)
  const cashJournalId = recordIdFromForm(formData.cashJournalId)
  if (receivableAccountId === null || outstandingAccountId === null || journalId === null || cashJournalId === null) return null

  const seqRaw = formData.sequence
  const sequence =
    seqRaw != null && seqRaw !== '' ? Math.max(0, Math.trunc(Number(seqRaw))) : 10

  return {
    name,
    paymentMethodType: paymentMethodTypeFromForm(formData.paymentMethodType),
    isCashCount: Boolean(formData.isCashCount),
    isCardPayment: Boolean(formData.isCardPayment),
    receivableAccountId,
    outstandingAccountId,
    journalId,
    cashJournalId,
    usePaymentTerminal:
      formData.usePaymentTerminal != null && String(formData.usePaymentTerminal).trim() !== ''
        ? String(formData.usePaymentTerminal)
        : undefined,
    splitTransactions: Boolean(formData.splitTransactions),
    openCashbox: Boolean(formData.openCashbox),
    image: undefined,
    sequence: sequence >>> 0,
  }
}

export function toCreateLoyaltyProgramParams(
  formData: Record<string, unknown>,
): CreateLoyaltyProgramParams | null {
  const name = String(formData.name ?? '').trim()
  const currencyId = recordIdFromForm(formData.currencyId)
  if (!name || currencyId == null) return null

  const vdRaw = formData.validityDuration
  const validityDuration =
    vdRaw != null && vdRaw !== '' ? Math.max(0, Math.trunc(Number(vdRaw))) : undefined

  const vdtRaw = formData.validityDurationType
  const validityDurationType =
    vdtRaw != null && String(vdtRaw).trim() !== '' ? String(vdtRaw) : undefined

  const limitRaw = formData.limitUsage
  const limitUsage =
    limitRaw != null && limitRaw !== '' ? Math.max(0, Math.trunc(Number(limitRaw))) >>> 0 : 0

  return {
    name,
    currencyId,
    programType: String(formData.programType ?? 'promotion'),
    isNominative: Boolean(formData.isNominative),
    triggerProductIds: parseU64IdList(formData.triggerProductIds),
    validityDuration: validityDuration !== undefined ? (validityDuration >>> 0) : undefined,
    validityDurationType,
    dateTo: optionalTimestampFromForm(formData.dateTo),
    limitUsage,
  }
}

export function logisticsParamsToJson(params: object): Record<string, unknown> {
  return stdbParamsToJson(params)
}
