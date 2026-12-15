import type { QueryRow as Row } from "@lumiere/query-hooks/http"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { stateName } from "@lumiere/query-hooks/hooks/order-to-cash"
import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
import type { ModuleAction } from "./reviewed-module-actions"

const id = parseRecordId
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
const same = (after: Row, before: Row, keys: string[]) =>
  keys.every(key => Object.hasOwn(before, key) && after[key] === before[key])

function period(label: string, from: "draft" | "open" | "closed"): ModuleAction {
  const close = from === "open"
  return {
    module: "accounting", resource: "account-periods", capability: "account_period",
    field: "state", label, from, to: close ? "closed" : "open",
    grants: from === "closed" ? [["account_period", "admin"]] : [],
    requires: row => !!id(row.fiscalYearId) && !!row.dateFrom && !!row.dateTo,
    build: (periodId, companyId) => close
      ? command("close_account_period", { companyId, periodId })
      : command("open_account_period", { companyId, periodId }),
    verify: (row, before) => same(row, before, ["fiscalYearId", "dateFrom", "dateTo"]),
  }
}

// A posted header alone cannot certify that the operator's reviewed ledger
// lines were posted. Bind every debit and credit to its account and move.
export function ledgerSnapshot(move: Row, lines: unknown, expected: "draft" | "posted") {
  if (!Array.isArray(lines) || lines.length < 2 || stateName(move.state) !== expected ||
      !id(move.journalId) || !id(move.currencyId) || !id(move.companyId) || !id(move.organizationId) || !id(move.id)) return
  const amounts = new Map<string, string>()
  let debit = 0, credit = 0
  for (const line of lines) {
    const key = id(line?.id)?.toString()
    if (!key || amounts.has(key) || !id(line.accountId) || id(line.moveId) !== id(move.id) ||
        id(line.organizationId) !== id(move.organizationId) || id(line.companyId) !== id(move.companyId) ||
        stateName(line.parentState) !== expected || !finite(line.debit) || !finite(line.credit) ||
        line.debit < 0 || line.credit < 0 || (line.debit && line.credit)) return
    debit += line.debit
    credit += line.credit
    amounts.set(key, JSON.stringify([String(line.accountId), line.debit, line.credit]))
  }
  if (!finite(debit) || !finite(credit) || debit <= 0 || Math.abs(debit - credit) > 1e-6) return
  return JSON.stringify([...amounts].sort())
}

function journal(label: string, type: "entry" | "ininvoice" | "inrefund"): ModuleAction {
  return {
    module: "accounting", resource: "account-moves", capability: "account_move",
    field: "state", label, from: "draft", to: "posted", grants: [["account_move_line", "read"]],
    requires: row => stateName(row.moveType) === type && !!ledgerSnapshot(row, row.lines, "draft") &&
      (type === "entry" || (!!id(row.partnerId) && finite(row.amountTotal) && row.amountTotal > 0)),
    // The native posting gate performs the three-way match and any required approval.
    build: moveId => command("post_account_move", { moveId }),
    verify: (row, before) => row.postedBefore === true && stateName(row.moveType) === type &&
      same(row, before, ["journalId", "currencyId", "amountTotal", "partnerId"]) &&
      ledgerSnapshot(row, row.lines, "posted") === ledgerSnapshot(before, before.lines, "draft"),
  }
}

// Outbound supplier payments create exactly two posted lines. A balanced
// entry with the same total could still belong to another payment or vendor.
function verifiedVendorPayment(row: Row, before: Row) {
  const move = row.paymentMove as Row | undefined
  const paymentId = id(row.id)
  if (!move || !paymentId || !id(row.moveId) || id(move.id) !== id(row.moveId) ||
      stateName(row.paymentType) !== "outbound" || stateName(row.partnerType) !== "supplier" ||
      row.reversalMoveId !== null || !same(row, before, ["amount", "journalId", "currencyId", "partnerId"]) ||
      !same(move, row, ["organizationId", "companyId", "journalId", "currencyId", "partnerId"]) ||
      stateName(move.moveType) !== "entry" || move.postedBefore !== true ||
      move.amountTotal !== row.amount || move.amountResidual !== 0 ||
      !Array.isArray(move.lines) || move.lines.length !== 2 || !ledgerSnapshot(move, move.lines, "posted")) return false
  const debit = move.lines.find(line => line.debit === row.amount)
  const credit = move.lines.find(line => line.credit === row.amount)
  return !!debit && !!credit && stateName(debit.accountInternalType) === "payable" &&
    id(debit.accountId) !== id(credit.accountId) && move.lines.every(line =>
      id(line.paymentId) === paymentId && id(line.partnerId) === id(row.partnerId) &&
      id(line.journalId) === id(row.journalId) && id(line.currencyId) === id(row.currencyId))
}

export const financeSteps: readonly ModuleAction[] = [
  period("Open fiscal period", "draft"),
  period("Close fiscal period", "open"),
  period("Reopen closed fiscal period", "closed"),
  journal("Post journal entry", "entry"),
  journal("Post vendor bill", "ininvoice"),
  journal("Post vendor credit", "inrefund"),
  {
    module: "accounting", resource: "bank-statements", capability: "account_bank_statement",
    field: "state", label: "Post balanced bank statement", from: "open", to: "posted",
    requires: row => row.dateDone === null && !!id(row.journalId) && !!id(row.currencyId) && finite(row.balanceStart) &&
      finite(row.balanceEndReal) && finite(row.balanceEnd) && Math.abs(row.balanceEnd - row.balanceEndReal) < 1e-6,
    build: (statementId, companyId) => command("post_account_bank_statement", { companyId, statementId }),
    verify: (row, before) => !!row.dateDone &&
      same(row, before, ["journalId", "currencyId", "balanceStart", "balanceEnd", "balanceEndReal"]),
  },
  {
    module: "accounting", resource: "account-payments", capability: "payment", permission: "post",
    grants: [["account_payment", "read"], ["account_move", "read"], ["account_move_line", "read"]],
    field: "state", label: "Post vendor payment", from: "notpaid", to: "paid",
    requires: row => stateName(row.partnerType) === "supplier" && stateName(row.paymentType) === "outbound" &&
      row.moveId === null && row.reversalMoveId === null && finite(row.amount) && row.amount > 0 &&
      !!id(row.partnerId) && !!id(row.currencyId) && !!id(row.journalId),
    build: paymentId => command("post_payment", { paymentId }),
    verify: verifiedVendorPayment,
  },
  {
    module: "expenses", resource: "expenses", capability: "hr_expense", permission: "update",
    grants: [["hr_expense_sheet", "read"]], controls: [["sheetId", "Expense sheet ID", "id"]],
    field: "state", label: "Submit expense to sheet", from: "draft", to: "submitted",
    requires: row => row.sheetId === null && !!id(row.employeeId) && !!id(row.currencyId) &&
      finite(row.totalAmount) && row.totalAmount > 0,
    build: (expenseId, _, __, ___, fields) => command("submit_expense", { expenseId, sheetId: BigInt(fields.sheetId) }),
    verify: (row, before, fields) => id(row.sheetId) === id(fields.sheetId) && row.sheetVerified === true &&
      same(row, before, ["employeeId", "currencyId", "totalAmount"]),
  },
]
