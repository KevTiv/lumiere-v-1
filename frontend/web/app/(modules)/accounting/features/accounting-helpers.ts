import type { FormValues } from "@lumiere/ui/lib/form-types"
import type { EntityRow } from "@lumiere/ui"
import { accountMoveType } from "@lumiere/erp-shared/state-registry"
import type { ClearablePatch } from "@/lib/accounting-create-params"
import { optionalBigIntU64, optionalTrimmedString as optionalText } from "@lumiere/erp-shared/form-coercion"
import type { UpdateCrossoveredBudgetLineParams, UpdateCrossoveredBudgetParams } from "@lumiere/stdb/types"
import { historicalPaymentReplayIsCallable } from "../historical-payment-replay-capability"
import { stbTimestampFromDate } from "@/lib/stb-timestamp"

export function copyAsRecord<T extends object>(row: T): EntityRow {
  return Object.fromEntries(Object.entries(row))
}

export function copyAsRecords<T extends object>(rows: readonly T[]): EntityRow[] {
  return rows.map(copyAsRecord)
}

export function moveTypeTag(row: EntityRow): string {
  return accountMoveType.id(row.moveType ?? row.move_type) ?? ""
}

export function paymentTermValueTag(
  raw: unknown,
): { tag: "Balance" } | { tag: "Percent" } | { tag: "Fixed" } {
  const s = String(raw ?? "Balance").trim()
  if (s === "Percent") return { tag: "Percent" }
  if (s === "Fixed") return { tag: "Fixed" }
  return { tag: "Balance" }
}

/** SpacetimeDB timestamp JSON → milliseconds since epoch. */
export function stdbTimestampToMs(ts: unknown): number | null {
  if (ts == null) return null
  const n = typeof ts === "bigint" ? Number(ts) : Number(ts)
  if (!Number.isFinite(n)) return null
  return n / 1000
}

export function dateInputToStdbTimestamp(value: unknown, fallback = new Date()) {
  if (value != null && String(value).trim() !== "") {
    const d = new Date(String(value))
    if (!Number.isNaN(d.getTime())) return stbTimestampFromDate(d)
  }
  return stbTimestampFromDate(fallback)
}

export function toUpdateBudgetParams(
  formData: FormValues,
): ClearablePatch<UpdateCrossoveredBudgetParams> {
  return {
    companyId: undefined,
    name: optionalText(formData.name),
    description: formData.description == null ? undefined : optionalText(formData.description) ?? null,
    dateFrom: formData.dateFrom ? dateInputToStdbTimestamp(formData.dateFrom) : undefined,
    dateTo: formData.dateTo ? dateInputToStdbTimestamp(formData.dateTo) : undefined,
  }
}

export function toUpdateBudgetLineParams(
  formData: FormValues,
): ClearablePatch<UpdateCrossoveredBudgetLineParams> {
  return {
    plannedAmount:
      formData.plannedAmount === "" || formData.plannedAmount == null
        ? undefined
        : Number(formData.plannedAmount),
    analyticAccountId:
      "analyticAccountId" in formData
        ? optionalBigIntU64(formData.analyticAccountId) ?? null
        : undefined,
    dateFrom: formData.dateFrom ? dateInputToStdbTimestamp(formData.dateFrom) : undefined,
    dateTo: formData.dateTo ? dateInputToStdbTimestamp(formData.dateTo) : undefined,
    metadata: formData.metadata == null ? undefined : optionalText(formData.metadata) ?? null,
  }
}

export function paymentTermIsActive(row: EntityRow): boolean {
  if (row.isActive === true || row.isActive === false) return Boolean(row.isActive)
  if (row.is_active === true || row.is_active === false) return Boolean(row.is_active)
  return true
}

export function parseCommaSeparatedBigInts(raw: unknown): bigint[] {
  const s = String(raw ?? "").trim()
  if (!s) return []
  const parts = s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)
  const out: bigint[] = []
  for (const p of parts) {
    try {
      out.push(BigInt(p))
    } catch {
      /* skip invalid token */
    }
  }
  return out
}

export function moveLineIdsFromRow(line: EntityRow): bigint[] {
  const raw = line.moveIds
  if (!Array.isArray(raw)) return []
  return raw.map((id) => BigInt(String(id)))
}

export type AccountingCsvImportKind =
  | "account"
  | "accountMove"
  | "outstandingDocuments"
  | "historicalDocumentsForPaymentReplay"
  | "accountMoveLine"
  | "tax"
  | "budget"
  | "budgetLine"
  | "analytic"

export const HISTORICAL_PAYMENT_REPLAY_CALLABLE = historicalPaymentReplayIsCallable()


export type AccountingDataAction =
  | "createAccount"
  | "createMove"
  | "createTax"
  | "createBudget"
  | "createAnalyticAccount"
  | "createAnalyticLine"
  | "createAnalyticDistributionModel"
  | "createReconciliationWidget"
  | "createFiscalYear"
  | "createAccountPeriod"
  | "createAccountPayment"
  | "createPaymentTerm"
  | "createPaymentTermLine"
  | "createAccountJournal"
  | "addAccountMoveLine"
  | "createCurrencyRate"
  | "createDepreciationLine"
  | "createIntercompanyRule"
  | "createIntercompanyTransaction"

export const ACCOUNTING_ACTION_TABS = {
  createAccount: "accounts",
  createMove: "journal-entries",
  createTax: "taxes",
  createBudget: "budgets",
  createAnalyticAccount: "analytic",
  createAnalyticLine: "analytic-lines",
  createAnalyticDistributionModel: "analytic-distribution",
  createReconciliationWidget: "reconciliation-widgets",
  createFiscalYear: "fiscal-years",
  createAccountPeriod: "account-periods",
  createAccountPayment: "payments",
  createPaymentTerm: "payment-terms",
  createPaymentTermLine: "payment-term-lines",
  createAccountJournal: "account-journals",
  addAccountMoveLine: "move-lines",
  createCurrencyRate: "fx-revaluation",
  createDepreciationLine: "fixed-assets",
  createIntercompanyRule: "intercompany-rules",
  createIntercompanyTransaction: "intercompany-transactions",
} as const satisfies Record<AccountingDataAction, string>

export const isAccountingDataAction = (action: string): action is AccountingDataAction =>
  Object.prototype.hasOwnProperty.call(ACCOUNTING_ACTION_TABS, action)

export const ACCOUNTING_CSV_TABS = {
  account: "accounts",
  accountMove: "journal-entries",
  outstandingDocuments: "journal-entries",
  historicalDocumentsForPaymentReplay: "journal-entries",
  accountMoveLine: "journal-entries",
  tax: "taxes",
  budget: "budgets",
  budgetLine: "budgets",
  analytic: "analytic",
} as const satisfies Record<AccountingCsvImportKind, string>
