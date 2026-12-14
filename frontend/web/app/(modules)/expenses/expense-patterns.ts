import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { moduleHistoryTimestampMs } from "@lumiere/ui/lib/module-history-filter"
import { expenseState } from "@lumiere/erp-shared/state-registry"
import { companyWorkflowRows, type ExpenseWorkflowRow } from "./expense-workflow-model"

interface ReviewExpense extends ExpenseWorkflowRow {
  date?: unknown
  productId?: unknown
}
interface Entry {
  id: string
  label: string
  day: string
  amount: number
  currencyId: string
}
export interface ExpensePattern {
  kind: "duplicate" | "repeated" | "increase" | "department"
  entries: Entry[]
  reference?: number
  departmentId?: string
}

/** Candidates only. Keep currencies, employees and source records separate. */
export function expensePatterns(
  expenses: readonly ReviewExpense[],
  employees: readonly (ExpenseWorkflowRow & { departmentId?: unknown })[],
  orgId: bigint,
  companyId: bigint,
) {
  const departments = new Map<string, string>()
  for (const employee of companyWorkflowRows(employees, orgId, companyId)) {
    const id = parseStrictU64(employee.id)
    const department = parseStrictU64(employee.departmentId)
    if (id && department) departments.set(String(id), String(department))
  }

  const sameDay = new Map<string, Entry[]>()
  const byAmount = new Map<string, Entry[]>()
  const byMerchant = new Map<string, Entry[]>()
  const byDepartment = new Map<string, Entry[]>()
  const seen = new Set<string>()
  const push = (map: Map<string, Entry[]>, key: string, value: Entry) => {
    const group = map.get(key) ?? []
    group.push(value)
    map.set(key, group)
  }

  for (const expense of companyWorkflowRows(expenses, orgId, companyId)) {
    const state = expenseState.id(expense.state)
    if (state !== "Posted" && state !== "Done") continue
    const id = parseStrictU64(expense.id)
    const employee = parseStrictU64(expense.employeeId)
    const currency = parseStrictU64(expense.currencyId)
    const at = moduleHistoryTimestampMs(expense.date, "UTC", "microseconds")
    const amount = expense.totalAmount
    if (
      !id ||
      !employee ||
      !currency ||
      at == null ||
      typeof amount !== "number" ||
      !Number.isFinite(amount) ||
      amount <= 0
    )
      continue
    if (seen.has(String(id))) return null
    seen.add(String(id))

    const merchant = typeof expense.merchantKey === "string" ? expense.merchantKey.trim() : ""
    const description = typeof expense.name === "string" ? expense.name.trim() : ""
    const day = new Date(at).toISOString().slice(0, 10)
    const entry = {
      id: String(id),
      label: merchant || description || `#${id}`,
      day,
      amount,
      currencyId: String(currency),
    }
    const department = departments.get(String(employee))
    if (department) push(byDepartment, `${department}:${currency}`, entry)
    if (!merchant && !description) continue
    const key = JSON.stringify([
      String(employee),
      String(currency),
      String(parseStrictU64(expense.productId) ?? ""),
      merchant ? "merchant" : "description",
      entry.label.toLowerCase().replace(/\s+/g, " "),
    ])
    push(sameDay, `${key}:${amount}:${day}`, entry)
    push(byAmount, `${key}:${amount}`, entry)
    push(byMerchant, key, entry)
  }

  const patterns: ExpensePattern[] = []
  const latest = (a: Entry, b: Entry) => b.day.localeCompare(a.day)
  for (const entries of sameDay.values()) {
    if (entries.length > 1) patterns.push({ kind: "duplicate", entries })
  }
  for (const entries of byAmount.values()) {
    if (entries.length >= 3 && new Set(entries.map(({ day }) => day.slice(0, 7))).size >= 3) {
      patterns.push({ kind: "repeated", entries: entries.sort(latest) })
    }
  }
  for (const entries of byMerchant.values()) {
    if (entries.length < 4) continue
    const newest = entries.sort(latest)[0]!
    const prior = entries
      .filter(({ day }) => day < newest.day)
      .map(({ amount }) => amount)
      .sort((a, b) => a - b)
    if (prior.length < 3 || entries[1]?.day === newest.day) continue
    const mid = Math.floor(prior.length / 2)
    const median = prior.length % 2 ? prior[mid]! : (prior[mid]! + prior[mid - 1]!) / 2
    if (newest.amount >= 2 * median) patterns.push({ kind: "increase", entries, reference: median })
  }
  patterns.sort((a, b) => latest(a.entries[0]!, b.entries[0]!))
  for (const [key, entries] of byDepartment) {
    patterns.push({ kind: "department", departmentId: key.split(":")[0], entries: entries.sort(latest) })
  }
  return patterns
}
