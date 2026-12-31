import type { MobileMoneyConnectionView } from "@lumiere/query-hooks/hooks/accounting"

export type MomoIdentifierKind = "merchant_code" | "msisdn"

export type MomoDialCode =
  | { ok: true; code: string; telHref: string }
  | { ok: false; reason: "identifier" | "phone" | "amount" }

/** MTN Rwanda subscriber number in the local 07XXXXXXXX form the USSD menu expects. */
function localMtnNumber(raw: string): string | null {
  const digits = raw.replace(/[\s()+.-]/g, "")
  const match = /^(?:250|0)?(7[89]\d{7})$/.exec(digits)
  return match ? `0${match[1]}` : null
}

/** MoMo only moves whole francs, so a fractional amount is rejected rather than rounded. */
export function wholeFrancs(value: string | number): number | null {
  const text = String(value).trim().replace(/[\s,]/g, "")
  if (!/^\d+(?:\.0+)?$/.test(text)) return null
  const amount = Number(text)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null
}

/**
 * MTN MoMo Rwanda USSD shortcut. The payer dials it from their own MTN line and
 * confirms with their PIN on the handset; the PIN is never part of the code.
 *
 * - MoMoPay merchant: `*182*8*1*CODE*AMOUNT#`
 * - Send to an MTN number: `*182*1*1*NUMBER*AMOUNT#`
 */
export function buildMomoDialCode(input: {
  identifierKind: MomoIdentifierKind
  identifier: string
  amount: string | number
}): MomoDialCode {
  let target: string
  if (input.identifierKind === "merchant_code") {
    const merchant = input.identifier.replace(/\s/g, "")
    if (!/^\d{5,10}$/.test(merchant)) return { ok: false, reason: "identifier" }
    target = `8*1*${merchant}`
  } else {
    const phone = localMtnNumber(input.identifier)
    if (!phone) return { ok: false, reason: "phone" }
    target = `1*1*${phone}`
  }
  const amount = wholeFrancs(input.amount)
  if (amount == null) return { ok: false, reason: "amount" }
  const code = `*182*${target}*${amount}#`
  return { ok: true, code, telHref: `tel:${code.replace("#", "%23")}` }
}

/** Wallets a customer can pay by dialling. API credentials are not needed. */
export function dialableWallets(
  connections: readonly MobileMoneyConnectionView[] | undefined,
): MobileMoneyConnectionView[] {
  return (connections ?? []).filter(
    (wallet) =>
      wallet.isActive &&
      wallet.providerCode.toLowerCase() === "mtn" &&
      wallet.countryCode.toUpperCase() === "RW" &&
      wallet.currencyCode.toUpperCase() === "RWF" &&
      buildMomoDialCode({
        identifierKind: walletIdentifierKind(wallet),
        identifier: wallet.displayNumber,
        amount: 1,
      }).ok,
  )
}

export function walletIdentifierKind(
  wallet: Pick<MobileMoneyConnectionView, "identifierKind">,
): MomoIdentifierKind {
  return wallet.identifierKind === "merchant_code" ? "merchant_code" : "msisdn"
}

/** The register method created with a wallet carries its name; never offer MTN codes for another network. */
export function walletsForRegisterMethod(
  wallets: readonly MobileMoneyConnectionView[],
  methodLabel: string,
): readonly MobileMoneyConnectionView[] {
  const label = methodLabel.trim().toLowerCase()
  const named = wallets.filter((wallet) => wallet.displayName.trim().toLowerCase() === label)
  if (named.length > 0) return named
  return /\b(mtn|momo|momopay|mobile money)\b/.test(label) && !/airtel|pesa/.test(label) ? wallets : []
}
