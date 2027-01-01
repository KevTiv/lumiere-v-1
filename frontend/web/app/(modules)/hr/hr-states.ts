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

interface HrJobPositionRow {
  state?: unknown
  State?: unknown
  isActive?: unknown
  is_active?: unknown
  companyId?: unknown
  company_id?: unknown
}

function normalizedJobState(value: unknown): string {
  if (typeof value === "string") return value.trim().toLowerCase()
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("tag" in value && typeof (value as { tag: unknown }).tag === "string") {
      return (value as { tag: string }).tag.trim().toLowerCase()
    }
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0]) return keys[0].trim().toLowerCase()
  }
  return ""
}

export function isOpenJobPosition(
  job: HrJobPositionRow,
  operatingCompanyId?: bigint | number | string | null,
): boolean {
  const active = job.isActive ?? job.is_active
  if (active === false) return false
  const state = normalizedJobState(job.state ?? job.State)
  if (state !== "recruit" && state !== "open") return false
  const companyId = job.companyId ?? job.company_id
  if (
    companyId != null &&
    operatingCompanyId != null &&
    operatingCompanyId !== "" &&
    String(operatingCompanyId) !== "0"
  ) {
    if (String(companyId) !== String(operatingCompanyId)) return false
  }
  return true
}
