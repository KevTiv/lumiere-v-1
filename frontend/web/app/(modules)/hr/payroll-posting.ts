import type { FormConfig, FormValues } from "@lumiere/ui/lib/form-types"
import { mergeFieldDefaultValues, mergeSelectOptionsForFields } from "@lumiere/ui/lib/form-config-merge"
import {
  accountAccountRowsToSelectOptions,
  accountJournalRowsToSelectOptions,
} from "../../../lib/form-lookup"

export interface PayrollJournalRow {
  id?: unknown
  code?: unknown
  name?: unknown
  active?: unknown
  type?: unknown
  type_?: unknown
  companyId?: unknown
  company_id?: unknown
}

export interface PayrollAccountRow {
  id?: unknown
  code?: unknown
  name?: unknown
  deprecated?: unknown
  isOffBalance?: unknown
  is_off_balance?: unknown
  internalType?: unknown
  internal_type?: unknown
  internalGroup?: unknown
  internal_group?: unknown
  companyId?: unknown
  company_id?: unknown
}

export interface PayrollAccountDefaults {
  expenseAccountId?: string
  payableAccountId?: string
  taxWithholdingAccountId?: string
}

export interface PostPayslipPayload {
  payslipId: number
  journalId: number
  expenseAccountId: number
  payableAccountId: number
  taxWithholdingAccountId?: number
  accountingDate: Date
}

export interface PayrollPayslipRow {
  id?: unknown
  grossWage?: unknown
  gross_wage?: unknown
  netWage?: unknown
  net_wage?: unknown
}

export interface PostPayslipFormBuildOptions {
  journals: readonly PayrollJournalRow[]
  accounts: readonly PayrollAccountRow[]
  operatingCompanyId?: bigint
  rows?: readonly PayrollPayslipRow[]
  noJournalsLabel?: string
  noAccountsLabel?: string
  noTaxWithholdingLabel?: string
  now?: Date
}

export interface PostPayslipValidationMessages {
  requiredFields?: string
  taxWithholdingRequired?: string
  invalidTaxWithholding?: string
}

function variantTag(value: unknown): string {
  if (typeof value === "string") return value.trim().toLowerCase()
  if (value && typeof value === "object") {
    const obj = value as { tag?: unknown; some?: unknown; none?: unknown }
    if (typeof obj.tag === "string") return obj.tag.trim().toLowerCase()
    if ("some" in obj) return variantTag(obj.some)
    if ("none" in obj) return ""
    const keys = Object.keys(obj)
    if (keys.length === 1) return keys[0]!.trim().toLowerCase()
  }
  return ""
}

function matchesCompany(row: { companyId?: unknown; company_id?: unknown }, operatingCompanyId?: bigint): boolean {
  if (operatingCompanyId == null || operatingCompanyId <= 0n) return true
  const raw = row.companyId ?? row.company_id
  if (raw == null || String(raw).trim() === "") return true
  return String(raw) === String(operatingCompanyId)
}

function rowIdString(row: { id?: unknown }): string | undefined {
  if (row.id == null) return undefined
  const s = String(row.id).trim()
  return s.length > 0 ? s : undefined
}

function accountSearchText(row: PayrollAccountRow): string {
  return `${String(row.code ?? "")} ${String(row.name ?? "")}`.toLowerCase()
}

function journalSearchText(row: PayrollJournalRow): string {
  return `${String(row.code ?? "")} ${String(row.name ?? "")}`.toLowerCase()
}

function accountCode(row: PayrollAccountRow): string {
  return String(row.code ?? "").trim()
}

function accountGroup(row: PayrollAccountRow): string {
  return variantTag(row.internalGroup ?? row.internal_group)
}

function accountInternalType(row: PayrollAccountRow): string {
  return variantTag(row.internalType ?? row.internal_type)
}

function isExpenseAccount(row: PayrollAccountRow): boolean {
  return accountGroup(row) === "expense" || accountInternalType(row) === "expense"
}

function isLiabilityOrPayableAccount(row: PayrollAccountRow): boolean {
  const group = accountGroup(row)
  const internalType = accountInternalType(row)
  return group === "liability" || internalType === "payable" || internalType === "liability"
}

const PAYROLL_JOURNAL_PATTERN = /\b(payroll|salar(?:y|ies)|wages?|payr)\b/i
const PAYROLL_JOURNAL_CODE_PATTERN = /^(PAY|PAYR|SAL)/i
const MISC_JOURNAL_PATTERN = /\b(misc|miscellaneous|general)\b/i

const PAYROLL_EXPENSE_PATTERN = /\b(payroll|salar(?:y|ies)|wages?|staff\s+cost|personnel|compensation|employee\s+(?:cost|benefit|expense))\b/i
const LIABILITY_WORD_PATTERN = /\b(payable|liability|liabilities|accrued|withhold(?:ing)?|paye)\b/i
const SALARY_PAYABLE_PATTERN = /\b(salar(?:y|ies)|payroll|wages?|net\s+pay|employee)\b/i
const TAX_WITHHOLDING_STRONG_PATTERN = /\b(withhold(?:ing)?|paye|payroll\s+tax|tax(?:es)?\s+payable|income\s+tax|statutory|social\s+security|pension|rssb|nssf|nhif)\b/i
const TAX_GENERIC_PATTERN = /\b(tax|taxes|vat|wht)\b/i

/** Active journals scoped to the operating company. */
export function filterCompanyJournals<T extends PayrollJournalRow>(
  journals: readonly T[],
  operatingCompanyId?: bigint,
): T[] {
  return journals.filter(
    (row) =>
      rowIdString(row) != null &&
      row.active !== false &&
      row.active !== 0 &&
      matchesCompany(row, operatingCompanyId),
  )
}

/** Active (non-deprecated, on-balance) accounts scoped to the operating company. */
export function filterCompanyAccounts<T extends PayrollAccountRow>(
  accounts: readonly T[],
  operatingCompanyId?: bigint,
): T[] {
  return accounts.filter(
    (row) =>
      rowIdString(row) != null &&
      row.deprecated !== true &&
      row.deprecated !== 1 &&
      row.isOffBalance !== true &&
      row.is_off_balance !== true &&
      matchesCompany(row, operatingCompanyId),
  )
}

/**
 * Picks the best default journal for payroll GL posting:
 * 1. Payroll/salary-named General journal (or any payroll-named journal)
 * 2. Miscellaneous / General journal (`type === General`)
 * 3. First active company journal
 */
export function selectDefaultPayrollJournalId(
  journals: readonly PayrollJournalRow[],
  operatingCompanyId?: bigint,
): string | undefined {
  const eligible = filterCompanyJournals(journals, operatingCompanyId)
  if (eligible.length === 0) return undefined

  const isGeneral = (row: PayrollJournalRow) => variantTag(row.type ?? row.type_) === "general"
  const isPayrollNamed = (row: PayrollJournalRow) =>
    PAYROLL_JOURNAL_PATTERN.test(journalSearchText(row)) ||
    PAYROLL_JOURNAL_CODE_PATTERN.test(String(row.code ?? "").trim())

  const pick =
    eligible.find((row) => isGeneral(row) && isPayrollNamed(row)) ??
    eligible.find((row) => isPayrollNamed(row)) ??
    eligible.find((row) => isGeneral(row) && MISC_JOURNAL_PATTERN.test(journalSearchText(row))) ??
    eligible.find((row) => isGeneral(row)) ??
    eligible[0]

  return pick ? rowIdString(pick) : undefined
}

/**
 * Picks sensible default GL accounts for payroll posting by account type, code, and name:
 * - `expenseAccountId`: salary/payroll expense account -> first Expense account -> 5xxx/6xxx
 * - `payableAccountId`: salaries/payroll payable liability -> Payable (non-tax) -> Liability (non-tax) -> any Payable/Liability/2xxx
 * - `taxWithholdingAccountId`: withholding/PAYE/payroll-tax liability -> generic tax liability -> undefined
 */
export function selectDefaultPayrollAccountIds(
  accounts: readonly PayrollAccountRow[],
  operatingCompanyId?: bigint,
): PayrollAccountDefaults {
  const eligible = filterCompanyAccounts(accounts, operatingCompanyId)
  if (eligible.length === 0) return {}

  const expense =
    eligible.find((row) => isExpenseAccount(row) && PAYROLL_EXPENSE_PATTERN.test(accountSearchText(row))) ??
    eligible.find(
      (row) =>
        !isLiabilityOrPayableAccount(row) &&
        PAYROLL_EXPENSE_PATTERN.test(accountSearchText(row)) &&
        !LIABILITY_WORD_PATTERN.test(accountSearchText(row)),
    ) ??
    eligible.find((row) => isExpenseAccount(row)) ??
    eligible.find((row) => /^[56]\d*/.test(accountCode(row)))

  const isTaxNamed = (row: PayrollAccountRow) =>
    TAX_WITHHOLDING_STRONG_PATTERN.test(accountSearchText(row)) ||
    TAX_GENERIC_PATTERN.test(accountSearchText(row))

  const payable =
    eligible.find(
      (row) =>
        isLiabilityOrPayableAccount(row) &&
        SALARY_PAYABLE_PATTERN.test(accountSearchText(row)) &&
        !isTaxNamed(row),
    ) ??
    eligible.find(
      (row) =>
        accountInternalType(row) === "payable" && !isTaxNamed(row),
    ) ??
    eligible.find(
      (row) =>
        accountGroup(row) === "liability" && !isTaxNamed(row),
    ) ??
    eligible.find((row) => isLiabilityOrPayableAccount(row)) ??
    eligible.find((row) => /^2\d*/.test(accountCode(row)) && !isTaxNamed(row)) ??
    eligible.find((row) => /^2\d*/.test(accountCode(row)))

  const payableId = payable ? rowIdString(payable) : undefined
  const notSameAsPayable = (row: PayrollAccountRow) =>
    payableId == null || rowIdString(row) !== payableId

  const taxWithholding =
    eligible.find(
      (row) =>
        isLiabilityOrPayableAccount(row) &&
        TAX_WITHHOLDING_STRONG_PATTERN.test(accountSearchText(row)) &&
        notSameAsPayable(row),
    ) ??
    eligible.find(
      (row) =>
        !isExpenseAccount(row) &&
        accountGroup(row) !== "income" &&
        accountGroup(row) !== "asset" &&
        TAX_WITHHOLDING_STRONG_PATTERN.test(accountSearchText(row)) &&
        notSameAsPayable(row),
    ) ??
    eligible.find(
      (row) =>
        isLiabilityOrPayableAccount(row) &&
        TAX_GENERIC_PATTERN.test(accountSearchText(row)) &&
        notSameAsPayable(row),
    ) ??
    eligible.find(
      (row) =>
        isLiabilityOrPayableAccount(row) &&
        TAX_WITHHOLDING_STRONG_PATTERN.test(accountSearchText(row)),
    )

  return {
    expenseAccountId: expense ? rowIdString(expense) : undefined,
    payableAccountId: payableId,
    taxWithholdingAccountId: taxWithholding ? rowIdString(taxWithholding) : undefined,
  }
}

function rowWage(row: PayrollPayslipRow, camelKey: "grossWage" | "netWage", snakeKey: "gross_wage" | "net_wage"): number {
  const parsed = Number(row[camelKey] ?? row[snakeKey])
  return Number.isFinite(parsed) ? parsed : 0
}

/** True when any selected payslip has a non-zero gross-to-net withholding difference (> 0.01). */
export function payslipsRequireTaxWithholding(rows: readonly PayrollPayslipRow[]): boolean {
  return rows.some((row) => {
    const gross = rowWage(row, "grossWage", "gross_wage")
    const net = rowWage(row, "netWage", "net_wage")
    return Math.abs(gross - net) > 0.01
  })
}

/** Local calendar date in `YYYY-MM-DD` form (avoids UTC date drift near midnight). */
export function localIsoDate(now = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, "0")
  const month = String(now.getMonth() + 1).padStart(2, "0")
  const day = String(now.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

/**
 * Hydrates `postPayslipForm` with readable journal/account select options (`code — name`)
 * and auto-selected sensible defaults for the operating company.
 */
export function buildPostPayslipFormConfig(
  baseForm: FormConfig,
  options: PostPayslipFormBuildOptions,
): FormConfig {
  const {
    journals,
    accounts,
    operatingCompanyId,
    rows = [],
    noJournalsLabel = "No journals available",
    noAccountsLabel = "No accounts available",
    noTaxWithholdingLabel = "None (gross equals net)",
    now = new Date(),
  } = options

  const eligibleJournals = filterCompanyJournals(journals, operatingCompanyId)
  const eligibleAccounts = filterCompanyAccounts(accounts, operatingCompanyId)
  const taxRequired = payslipsRequireTaxWithholding(rows)

  const journalOptions =
    eligibleJournals.length > 0
      ? accountJournalRowsToSelectOptions(eligibleJournals)
      : [{ value: "", label: noJournalsLabel, disabled: true }]

  const accountOptions =
    eligibleAccounts.length > 0
      ? accountAccountRowsToSelectOptions(eligibleAccounts)
      : [{ value: "", label: noAccountsLabel, disabled: true }]

  const taxAccountOptions =
    eligibleAccounts.length > 0
      ? taxRequired
        ? accountOptions
        : [{ value: "", label: noTaxWithholdingLabel }, ...accountOptions]
      : [{ value: "", label: noAccountsLabel, disabled: true }]

  const defaultJournalId = selectDefaultPayrollJournalId(eligibleJournals, operatingCompanyId)
  const defaultAccounts = selectDefaultPayrollAccountIds(eligibleAccounts, operatingCompanyId)

  const withOptions = mergeSelectOptionsForFields(baseForm, {
    journalId: journalOptions,
    expenseAccountId: accountOptions,
    payableAccountId: accountOptions,
    taxWithholdingAccountId: taxAccountOptions,
  })

  const withTaxRequirement: FormConfig = {
    ...withOptions,
    sections: withOptions.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) =>
        field.name === "taxWithholdingAccountId"
          ? { ...field, required: taxRequired }
          : field,
      ),
    })),
  }

  return mergeFieldDefaultValues(withTaxRequirement, {
    journalId: defaultJournalId,
    accountingDate: localIsoDate(now),
    expenseAccountId: defaultAccounts.expenseAccountId,
    payableAccountId: defaultAccounts.payableAccountId,
    taxWithholdingAccountId: defaultAccounts.taxWithholdingAccountId ?? "",
  })
}

function parsePositiveId(value: unknown): number | null {
  if (typeof value === "bigint") {
    const num = Number(value)
    return Number.isSafeInteger(num) && num > 0 ? num : null
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!/^[1-9]\d*$/.test(trimmed)) return null
    const num = Number(trimmed)
    return Number.isSafeInteger(num) && num > 0 ? num : null
  }
  return null
}

function parseAccountingDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

/**
 * Validates payroll posting inputs and builds `postPayslip` payloads for every selected row.
 * Always throws a descriptive Error if any required ID or date is missing or invalid.
 */
export function buildPostPayslipPayloads(
  rows: readonly PayrollPayslipRow[],
  formData: FormValues,
  messages: PostPayslipValidationMessages = {},
): PostPayslipPayload[] {
  const requiredFieldsMsg =
    messages.requiredFields ??
    "Select a journal, payroll expense account, salaries payable account, and accounting date before posting."
  const taxRequiredMsg =
    messages.taxWithholdingRequired ??
    "Select a tax withholding account when gross wage differs from net wage."
  const invalidTaxMsg =
    messages.invalidTaxWithholding ??
    "Select a valid tax withholding account or leave it blank when gross equals net."

  if (rows.length === 0) {
    throw new Error("Select at least one approved payslip to post.")
  }

  const journalId = parsePositiveId(formData.journalId)
  const expenseAccountId = parsePositiveId(formData.expenseAccountId)
  const payableAccountId = parsePositiveId(formData.payableAccountId)
  const accountingDate = parseAccountingDate(formData.accountingDate)

  if (journalId == null || expenseAccountId == null || payableAccountId == null || accountingDate == null) {
    throw new Error(requiredFieldsMsg)
  }

  const rawTax = formData.taxWithholdingAccountId
  const hasTaxInput = rawTax != null && String(rawTax).trim() !== ""
  let taxWithholdingAccountId: number | undefined
  if (hasTaxInput) {
    const parsedTax = parsePositiveId(rawTax)
    if (parsedTax == null) {
      throw new Error(invalidTaxMsg)
    }
    taxWithholdingAccountId = parsedTax
  }

  if (payslipsRequireTaxWithholding(rows) && taxWithholdingAccountId === undefined) {
    throw new Error(taxRequiredMsg)
  }

  return rows.map((row) => {
    const payslipId = parsePositiveId(row.id)
    if (payslipId == null) {
      throw new Error("Selected payslip is missing a valid ID.")
    }
    return {
      payslipId,
      journalId,
      expenseAccountId,
      payableAccountId,
      taxWithholdingAccountId,
      accountingDate,
    }
  })
}
