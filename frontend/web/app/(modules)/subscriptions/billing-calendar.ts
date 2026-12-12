import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import {
  labelFor,
  operationalDay,
  plusDays,
  scopedById,
  type CompanyScope,
} from "../../../components/operational-followups-model"
import { subscriptionStateOf } from "./subscription-status"

export interface ContractBilling {
  id: string
  code: string
  date: string
  atRisk: boolean
  contract: { amount: number; currency: string } | null
}

/** One upcoming contract date per active subscription. It is not a collected payment or a renewal event. */
export function billingCalendar(
  rows: readonly RowValueMap[],
  scope: CompanyScope,
  currencies: ReadonlyMap<string, string>,
  today: string,
) {
  const end = plusDays(today, 30)
  const calendar: ContractBilling[] = []
  for (const [id, row] of scopedById(rows, scope)) {
    if (
      subscriptionStateOf(row) !== "active" ||
      getRowField(row, "isActive") !== true ||
      getRowField(row, "isTrial") !== false
    )
      continue
    const date = operationalDay(getRowField(row, "recurringNextDate"))
    const close = unwrapEntityValue(getRowField(row, "closeDate"))
    if (!date || (close !== null && (operationalDay(close) ?? "") <= date)) continue
    const amount = getRowField(row, "recurringTotal")
    const currencyId = parseStrictU64(getRowField(row, "currencyId"))
    const currency = currencyId && currencies.get(String(currencyId))
    const contract =
      typeof amount === "number" &&
      Number.isFinite(amount) &&
      amount >= 0 &&
      currency &&
      /^[A-Z]{3}$/.test(currency)
        ? { amount, currency }
        : null
    calendar.push({ id, code: labelFor(row, "code", id), date, atRisk: row.health === "at_risk", contract })
  }
  calendar.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  return {
    past: calendar.filter((row) => row.date < today),
    upcoming: calendar.filter((row) => row.date >= today && row.date < end),
    risk: calendar.filter((row) => row.atRisk),
  }
}

export function contractTotals(rows: readonly ContractBilling[]) {
  const totals = new Map<string, number>()
  for (const { contract } of rows) {
    if (!contract) return null
    const total = (totals.get(contract.currency) ?? 0) + contract.amount
    if (!Number.isFinite(total)) return null
    totals.set(contract.currency, total)
  }
  return totals
}
