/**
 * Payment term line rule used to preview invoice due dates on the client.
 * Mirrors `AccountPaymentTermLine` in `spacetimedb/src/accounting/payment_terms.rs`.
 */
export interface PaymentTermDueDateLine {
  days: number
  months: number
  daysAfterEndOfMonth: boolean
  sequence?: number
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function computeLineDueDate(
  year: number,
  month: number,
  day: number,
  line: PaymentTermDueDateLine,
): string {
  const months = Number.isFinite(line.months) && line.months > 0 ? Math.trunc(line.months) : 0
  const days = Number.isFinite(line.days) && line.days > 0 ? Math.trunc(line.days) : 0

  const totalMonths = year * 12 + (month - 1) + months
  const targetYear = Math.floor(totalMonths / 12)
  const targetMonth = (totalMonths % 12) + 1
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate()

  const baseDay = line.daysAfterEndOfMonth
    ? lastDayOfTargetMonth
    : Math.min(day, lastDayOfTargetMonth)

  const resolved = new Date(Date.UTC(targetYear, targetMonth - 1, baseDay + days))
  return resolved.toISOString().slice(0, 10)
}

/**
 * Compute the final maturity due date (`YYYY-MM-DD`) from an invoice date (`YYYY-MM-DD`)
 * and the payment term's installment lines. Matches the server-side `compute_due_date_from_lines`:
 * - Adds `months` (clamping to the last day of short months),
 * - Optionally snaps to the last day of that month when `daysAfterEndOfMonth` is true,
 * - Adds `days`,
 * - Returns the latest due date across all lines, or `invoiceDate` when no lines are defined.
 */
export function computePaymentTermDueDate(
  invoiceDate: string,
  lines?: readonly PaymentTermDueDateLine[],
): string {
  const match = ISO_DATE_RE.exec(invoiceDate.trim())
  if (!match) return ""
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year
    || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day
  ) {
    return ""
  }
  if (!lines || lines.length === 0) {
    return invoiceDate.trim()
  }
  let latest = ""
  for (const line of lines) {
    const candidate = computeLineDueDate(year, month, day, line)
    if (latest === "" || candidate > latest) {
      latest = candidate
    }
  }
  return latest || invoiceDate.trim()
}
