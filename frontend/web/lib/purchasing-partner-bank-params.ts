/**
 * Partner bank forms → SpacetimeDB reducer params.
 */

import { recordIdFromForm } from "@lumiere/erp-shared/u64"
import type { CreatePartnerBankParams } from '@lumiere/stdb/types'

export function toCreatePartnerBankParams(
  formData: Record<string, unknown>,
): CreatePartnerBankParams | null {
  const partnerId = recordIdFromForm(formData.partnerId)
  const currencyId = recordIdFromForm(formData.currencyId)
  const accStr = String(formData.accNumber ?? '')
  if (partnerId == null || currencyId === null || accStr.trim() === '') return null

  return {
    partnerId,
    accNumber: accStr.trim(),
    accHolderName:
      formData.accHolderName != null && String(formData.accHolderName).trim() !== ''
        ? String(formData.accHolderName)
        : undefined,
    bankId: undefined,
    currencyId,
    companyId: undefined,
    allowOutPayment: Boolean(formData.allowOutPayment),
    sequence: undefined,
    journalId: undefined,
    metadata: undefined,
  }
}

export function toUpdatePartnerBankParams(
  formData: Record<string, unknown>,
): { bankId: bigint; params: Record<string, unknown> } | null {
  const bankId = recordIdFromForm(formData.bankId)
  if (bankId == null) return null

  const accRaw = formData.accNumber
  const accNumber =
    accRaw != null && String(accRaw).trim() !== '' ? String(accRaw).trim() : undefined

  const holderRaw = formData.accHolderName
  const accHolderName =
    holderRaw != null && String(holderRaw).trim() !== '' ? String(holderRaw) : undefined

  return {
    bankId,
    params: {
      accNumber,
      accHolderName,
      allowOutPayment:
        formData.allowOutPayment === undefined ? undefined : Boolean(formData.allowOutPayment),
      active: formData.active === undefined ? undefined : Boolean(formData.active),
    } as Record<string, unknown>,
  }
}
