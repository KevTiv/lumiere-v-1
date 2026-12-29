import { entityEnumTag } from "@lumiere/ui/lib/entity-row-values"
import { recordOptions, type LinkedOption } from "../../../lib/linked-options"

type Id = bigint | number | string
type Named = ReadonlyMap<string, string>

interface OrderRow { id: Id; companyId: Id; productId: Id; productQty: number; origin?: string | null; state: unknown; lotProducingId?: Id | null }
interface LotRow { id: Id; companyId: Id; productId: Id; name: string }
interface MoveRow { id: Id; name?: string; moveType?: unknown; state?: unknown }
interface LineRow {
  id: Id; companyId?: Id; moveId?: Id; name?: string | null; balance?: number
  accountInternalGroup?: string | null; groupTaxId?: Id | null; taxLineId?: Id | null
}
interface ReportRow { id: Id; companyId: Id; name: string; state: unknown; accountMoveId?: Id | null }

const parts = (...values: (string | null | undefined)[]) => values.map((value) => value?.trim()).filter(Boolean).join(" · ")

/** A new run starts from a draft order; linking finished work needs a completed one. A resumed order always stays. */
export function orderOptions(
  orders: readonly OrderRow[], companyId: string, run: boolean, products: Named, locale: string, resumed?: string,
): LinkedOption[] {
  return recordOptions(
    orders.filter((order) => String(order.companyId) === companyId &&
      (String(order.id) === resumed || entityEnumTag(order.state) === (run ? "Draft" : "Done"))),
    (order) => parts(products.get(String(order.productId)), order.productQty.toLocaleString(locale), order.origin),
  )
}

/** The output lot holds the order's product; the live lot never does. */
export function lotOptions(
  lots: readonly LotRow[], companyId: string, side: "live" | "output", orderProductId: string | undefined, products: Named,
): LinkedOption[] {
  return recordOptions(
    lots.filter((lot) => String(lot.companyId) === companyId &&
      (!orderProductId || (String(lot.productId) === orderProductId) === (side === "output"))),
    (lot) => parts(lot.name, products.get(String(lot.productId))),
  )
}

export function costReportOptions(reports: readonly ReportRow[], companyId: string): LinkedOption[] {
  return recordOptions(
    reports.filter((report) => String(report.companyId) === companyId && report.accountMoveId != null &&
      ["Posted", "Done"].includes(entityEnumTag(report.state) ?? "")),
    (report) => report.name,
  )
}

const moveTypes = { vendor_bill: ["InInvoice", "InRefund"], journal: ["Entry"], expense_report: null } as const

/** Mirrors the server's rule: a posted, nonzero, non-tax expense line from the chosen kind of record. */
export function costLineOptions(
  lines: readonly LineRow[], moves: readonly MoveRow[], companyId: string,
  kind: keyof typeof moveTypes, reportMoveId: string | undefined, locale: string,
): LinkedOption[] {
  const types: readonly string[] | null = moveTypes[kind]
  const posted = new Map(moves.filter((move) => entityEnumTag(move.state) === "Posted" &&
    (types ? types.includes(entityEnumTag(move.moveType) ?? "") : String(move.id) === reportMoveId))
    .map((move) => [String(move.id), move.name]))
  return recordOptions(
    lines.filter((line) => String(line.companyId) === companyId && posted.has(String(line.moveId)) &&
      line.accountInternalGroup?.toLowerCase() === "expense" && !!line.balance && line.groupTaxId == null && line.taxLineId == null),
    (line) => {
      const entry = posted.get(String(line.moveId))
      return parts(entry, line.name === entry ? null : line.name, line.balance?.toLocaleString(locale))
    },
  )
}

/** Earlier values, newest first, so a new batch starts from what this company already uses. */
export function usedValues(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Map<string, string>()
  for (const value of values) {
    const text = value?.trim()
    if (text && !seen.has(text.toLowerCase())) seen.set(text.toLowerCase(), text)
  }
  return [...seen.values()]
}

/** B-20261228, then B-20261228-2 when that name is already on the list. */
export function suggestedReference(prefix: string, startDate: string, used: readonly string[]): string {
  if (!startDate) return ""
  const base = `${prefix}-${startDate.replaceAll("-", "")}`
  const taken = new Set(used.map((reference) => reference.trim().toLowerCase()))
  let reference = base
  for (let next = 2; taken.has(reference.toLowerCase()); next++) reference = `${base}-${next}`
  return reference
}
