import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { TFunction } from "i18next"
import { postPayslipForm } from "@lumiere/ui/lib/hr-form-configs"
import {
  buildPostPayslipFormConfig,
  buildPostPayslipPayloads,
  filterCompanyAccounts,
  filterCompanyJournals,
  localIsoDate,
  payslipsRequireTaxWithholding,
  selectDefaultPayrollAccountIds,
  selectDefaultPayrollJournalId,
  type PayrollAccountRow,
  type PayrollJournalRow,
} from "./payroll-posting"

const identityT = ((key: string, opts?: { defaultValue?: string }) =>
  opts?.defaultValue ?? key) as unknown as TFunction

describe("payroll posting defaults and form config", () => {
  const seededJournals: PayrollJournalRow[] = [
    { id: 1n, code: "INV", name: "Customer Invoices", type: { tag: "Sale" }, active: true, companyId: 10n },
    { id: 2n, code: "BILL", name: "Vendor Bills", type: { tag: "Purchase" }, active: true, companyId: 10n },
    { id: 3n, code: "MISC", name: "Miscellaneous", type: { tag: "General" }, active: true, companyId: 10n },
    { id: 4n, code: "BNK", name: "Bank", type: { tag: "Bank" }, active: true, companyId: 10n },
    { id: 5n, code: "PAY", name: "Payroll (Other Company)", type: { tag: "General" }, active: true, companyId: 99n },
    { id: 6n, code: "PAY-OLD", name: "Payroll Inactive", type: { tag: "General" }, active: false, companyId: 10n },
  ]

  const seededAccounts: PayrollAccountRow[] = [
    { id: 101n, code: "1100", name: "Accounts Receivable", internalType: { tag: "Receivable" }, internalGroup: { tag: "Asset" }, deprecated: false, isOffBalance: false, companyId: 10n },
    { id: 102n, code: "1200", name: "Bank", internalType: { tag: "Liquidity" }, internalGroup: { tag: "Asset" }, deprecated: false, isOffBalance: false, companyId: 10n },
    { id: 103n, code: "2000", name: "Accounts Payable", internalType: { tag: "Payable" }, internalGroup: { tag: "Liability" }, deprecated: false, isOffBalance: false, companyId: 10n },
    { id: 104n, code: "4000", name: "Product Sales", internalType: { tag: "Income" }, internalGroup: { tag: "Income" }, deprecated: false, isOffBalance: false, companyId: 10n },
    { id: 105n, code: "5000", name: "Cost of Goods Sold", internalType: { tag: "Expense" }, internalGroup: { tag: "Expense" }, deprecated: false, isOffBalance: false, companyId: 10n },
    { id: 106n, code: "6100", name: "Salaries Expense (Deprecated)", internalType: { tag: "Expense" }, internalGroup: { tag: "Expense" }, deprecated: true, isOffBalance: false, companyId: 10n },
    { id: 107n, code: "6200", name: "Salaries Expense (Other Co)", internalType: { tag: "Expense" }, internalGroup: { tag: "Expense" }, deprecated: false, isOffBalance: false, companyId: 99n },
  ]

  it("filters out inactive journals, deprecated/off-balance accounts, and other-company rows", () => {
    assert.deepEqual(
      filterCompanyJournals(seededJournals, 10n).map((j) => String(j.id)),
      ["1", "2", "3", "4"],
    )
    assert.deepEqual(
      filterCompanyAccounts(
        [
          ...seededAccounts,
          { id: 108n, code: "9000", name: "Off Balance", internalGroup: { tag: "Expense" }, deprecated: false, isOffBalance: true, companyId: 10n },
        ],
        10n,
      ).map((a) => String(a.id)),
      ["101", "102", "103", "104", "105"],
    )
  })

  it("defaults to Miscellaneous/General journal when no payroll journal exists, and prefers payroll journal when present", () => {
    assert.equal(selectDefaultPayrollJournalId(seededJournals, 10n), "3")

    const withPayrollJournal: PayrollJournalRow[] = [
      ...seededJournals,
      { id: 7n, code: "PAY", name: "Payroll Journal", type: { tag: "General" }, active: true, companyId: 10n },
    ]
    assert.equal(selectDefaultPayrollJournalId(withPayrollJournal, 10n), "7")
  })

  it("selects sensible fallback accounts on minimal seeded chart of accounts", () => {
    assert.deepEqual(selectDefaultPayrollAccountIds(seededAccounts, 10n), {
      expenseAccountId: "105",
      payableAccountId: "103",
      taxWithholdingAccountId: undefined,
    })
  })

  it("prefers dedicated salary expense, salaries payable, and PAYE/tax withholding accounts when present", () => {
    const fullCoa: PayrollAccountRow[] = [
      ...seededAccounts,
      { id: 201n, code: "6100", name: "Salaries and Wages Expense", internalType: { tag: "Expense" }, internalGroup: { tag: "Expense" }, deprecated: false, isOffBalance: false, companyId: 10n },
      { id: 202n, code: "2100", name: "Salaries Payable", internalType: { tag: "Liability" }, internalGroup: { tag: "Liability" }, deprecated: false, isOffBalance: false, companyId: 10n },
      { id: 203n, code: "2150", name: "PAYE Tax Withholding Payable", internalType: { tag: "Liability" }, internalGroup: { tag: "Liability" }, deprecated: false, isOffBalance: false, companyId: 10n },
    ]

    assert.deepEqual(selectDefaultPayrollAccountIds(fullCoa, 10n), {
      expenseAccountId: "201",
      payableAccountId: "202",
      taxWithholdingAccountId: "203",
    })
  })

  it("builds searchable named pickers with defaults and switches tax withholding requirement based on gross vs net", () => {
    const fixedDate = new Date(2026, 11, 27, 12, 0, 0)
    const equalRows = [{ id: 50, grossWage: 5000, netWage: 5000 }]
    const formEqual = buildPostPayslipFormConfig(postPayslipForm(identityT), {
      journals: seededJournals,
      accounts: seededAccounts,
      operatingCompanyId: 10n,
      rows: equalRows,
      now: fixedDate,
    })

    const fields = formEqual.sections.flatMap((section) => section.fields)
    const byName = Object.fromEntries(fields.map((field) => [field.name, field]))

    assert.equal(byName.journalId.type, "select")
    assert.equal(byName.journalId.defaultValue, "3")
    assert.equal(byName.accountingDate.defaultValue, localIsoDate(fixedDate))
    assert.equal(byName.expenseAccountId.type, "select")
    assert.equal(byName.expenseAccountId.defaultValue, "105")
    assert.equal(byName.payableAccountId.type, "select")
    assert.equal(byName.payableAccountId.defaultValue, "103")
    assert.equal(byName.taxWithholdingAccountId.type, "select")
    assert.equal(byName.taxWithholdingAccountId.required, false)
    assert.equal(byName.taxWithholdingAccountId.defaultValue, "")

    if (byName.journalId.type === "select") {
      assert.equal(byName.journalId.searchable, true)
      assert.ok(byName.journalId.options.some((o) => o.value === "3" && o.label === "MISC — Miscellaneous"))
    }
    if (byName.taxWithholdingAccountId.type === "select") {
      assert.equal(byName.taxWithholdingAccountId.options[0]?.value, "")
    }

    const withheldRows = [{ id: 51, grossWage: 5000, netWage: 4200 }]
    assert.equal(payslipsRequireTaxWithholding(withheldRows), true)
    const formWithheld = buildPostPayslipFormConfig(postPayslipForm(identityT), {
      journals: seededJournals,
      accounts: seededAccounts,
      operatingCompanyId: 10n,
      rows: withheldRows,
      now: fixedDate,
    })
    const taxField = formWithheld.sections
      .flatMap((section) => section.fields)
      .find((field) => field.name === "taxWithholdingAccountId")
    assert.equal(taxField?.required, true)
    if (taxField?.type === "select") {
      assert.notEqual(taxField.options[0]?.value, "")
    }
  })

  it("validates required IDs and throws instead of silently returning on missing or invalid values", () => {
    const equalRows = [{ id: 50, grossWage: 5000, netWage: 5000 }]
    const withheldRows = [{ id: 51, grossWage: 5000, netWage: 4100 }]

    assert.throws(
      () =>
        buildPostPayslipPayloads(equalRows, {
          journalId: "",
          expenseAccountId: "105",
          payableAccountId: "103",
          accountingDate: "2026-12-27",
        }),
      /journal/i,
    )

    assert.throws(
      () =>
        buildPostPayslipPayloads(equalRows, {
          journalId: "3",
          expenseAccountId: "",
          payableAccountId: "103",
          accountingDate: "2026-12-27",
        }),
      /expense account/i,
    )

    assert.throws(
      () =>
        buildPostPayslipPayloads(equalRows, {
          journalId: "3",
          expenseAccountId: "105",
          payableAccountId: "0",
          accountingDate: "2026-12-27",
        }),
      /payable account/i,
    )

    assert.throws(
      () =>
        buildPostPayslipPayloads(withheldRows, {
          journalId: "3",
          expenseAccountId: "105",
          payableAccountId: "103",
          taxWithholdingAccountId: "",
          accountingDate: "2026-12-27",
        }),
      /tax withholding/i,
    )

    const valid = buildPostPayslipPayloads(withheldRows, {
      journalId: "3",
      expenseAccountId: "105",
      payableAccountId: "103",
      taxWithholdingAccountId: "203",
      accountingDate: "2026-12-27",
    })
    assert.equal(valid.length, 1)
    assert.equal(valid[0]?.payslipId, 51)
    assert.equal(valid[0]?.journalId, 3)
    assert.equal(valid[0]?.expenseAccountId, 105)
    assert.equal(valid[0]?.payableAccountId, 103)
    assert.equal(valid[0]?.taxWithholdingAccountId, 203)
    assert.ok(valid[0]?.accountingDate instanceof Date)
  })
})
