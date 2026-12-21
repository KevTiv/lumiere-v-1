import type { CreateMobileMoneyIntentInput } from "@lumiere/query-hooks/hooks/accounting"

function asTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : ""
}

type CollectionFormFields = {
  connectionId?: unknown
  partnerId?: unknown
  payerMsisdn?: unknown
  amount?: unknown
  payerMessage?: unknown
}

/**
 * Map the collection form into the authenticated HTTP DTO. The server resolves
 * currency and generates masked/hashed evidence for the native reducer; those
 * fields are intentionally not accepted from the browser.
 */
export function toCreatePaymentCollectionIntentParamsFromForm(
  data: CollectionFormFields,
  context: Pick<CreateMobileMoneyIntentInput, "companyId" | "sourceMoveId">,
): CreateMobileMoneyIntentInput | null {
  const connectionId = Number(asTrimmed(data.connectionId))
  const partnerId = Number(asTrimmed(data.partnerId))
  const payerMsisdn = asTrimmed(data.payerMsisdn)
  const amount = asTrimmed(data.amount)

  if (!Number.isSafeInteger(connectionId) || connectionId <= 0 ||
      !Number.isSafeInteger(partnerId) || partnerId <= 0 || !payerMsisdn || !amount) {
    return null
  }

  return {
    companyId: context.companyId,
    sourceMoveId: context.sourceMoveId,
    connectionId,
    partnerId,
    amount,
    payerMsisdn,
    payerMessage: asTrimmed(data.payerMessage) || undefined,
  }
}
