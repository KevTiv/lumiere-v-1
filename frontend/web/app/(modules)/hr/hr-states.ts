import { hrContractState, hrLeaveState, hrPayslipState } from "@lumiere/erp-shared/state-registry"

interface HrStateRow {
  state?: unknown
  State?: unknown
}

export const leaveRowState = (row: HrStateRow) => hrLeaveState.id(row.state ?? row.State)
export const contractState = (row: HrStateRow) => hrContractState.id(row.state ?? row.State)
export const payslipState = (row: HrStateRow) => hrPayslipState.id(row.state ?? row.State)

export function isPendingLeave(row: HrStateRow) {
  const state = leaveRowState(row)
  return state === "Confirm" || state === "ValidatedOne"
}

export function canCancelContract(row: HrStateRow) {
  const state = contractState(row)
  return state === "New" || state === "Open"
}

export function canCancelPayslip(row: HrStateRow) {
  const state = payslipState(row)
  return state === "Draft" || state === "Verify"
}
