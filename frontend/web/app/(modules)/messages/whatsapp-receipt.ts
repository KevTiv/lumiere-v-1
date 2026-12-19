import { isoDate, money, reportTime } from "./whatsapp-extract"
import type { Proposal } from "./whatsapp-history-types"

export const receiptFields = ["amount", "currency", "date", "time", "reference"] as const
type Fields = Partial<Pick<Proposal, (typeof receiptFields)[number]>>

// Only use a single labelled total. Receipts often also show tax, a subtotal,
// tendered cash and change, none of which should populate the amount.
const totalLabel = /^(?:grand total|total(?: due| ttc| amount| à payer)?|amount due|montant total|jumla)\b\s*[:=]?\s*/i
const reference = /^(?:ref(?:erence)?|référence|receipt|invoice|facture|reçu)\s*(?:no\.?|number|n°|[:#])\s*[:#]?\s*([a-z0-9][a-z0-9/-]{0,119})$/i

export function receiptSuggestions(text: string): Fields {
  const fields: Fields = {}
  const lines = text.split(/\r\n?|\n/).map(line => line.trim().replace(/\s+/g, " "))
  const totals = lines.filter(line => totalLabel.test(line))
  if (totals.length === 1) {
    const printed = totals[0]!.replace(totalLabel, "")
    if (/^(?:[a-z€£$]{1,4} ?)?\d[\d., ]*(?:[a-z€£$]{1,4})?$/i.test(printed)) {
      const { amount, currency } = money("total " + printed)
      if (amount && (currency || /^[\d., $]+$/.test(printed))) {
        fields.amount = amount
        if (currency) fields.currency = currency
      }
    }
  }
  const refs = lines.flatMap(line => reference.exec(line)?.[1] ?? [])
  if (refs.length === 1 && /\d/.test(refs[0]!)) fields.reference = refs[0]!

  // The export date order doesn't tell us the receipt printer's locale.
  const dates = text.match(/\b(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{4})\b/g)
  if (dates?.length === 1) {
    const valid = new Set([isoDate(dates[0]!, "MDY"), isoDate(dates[0]!, "DMY")].filter(Boolean))
    if (valid.size === 1) fields.date = [...valid][0]
  }
  const time = reportTime(text.toLowerCase().replace(/\b(\d{1,2}:\d{2}):[0-5]\d\b/g, "$1"))
  if (time) fields.time = time
  return fields
}
