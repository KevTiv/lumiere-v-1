import type { FormConfig } from "@lumiere/ui"
import type { FormValues } from "@lumiere/ui/lib/form-types"

export interface PayslipApprovalRow {
  id?: unknown
  grossWage?: unknown
  gross_wage?: unknown
  netWage?: unknown
  net_wage?: unknown
}

export interface ConfirmPayslipPayload {
  payslipId: number
  grossWage: number
  netWage: number
  calculationSource: "manual"
}

function parseOptionalWageOverride(value: unknown): number | undefined {
  if (value === "" || value === null || value === undefined) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function rowWage(row: PayslipApprovalRow, camelKey: "grossWage" | "netWage", snakeKey: "gross_wage" | "net_wage"): number {
  const parsed = Number(row[camelKey] ?? row[snakeKey])
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Builds the payslip approval form.
 * When approving a single payslip, optional gross/net wage override fields are shown.
 * When approving multiple payslips in bulk, wage override fields are omitted so one
 * typed wage is never applied across different employees' payslips.
 */
export function buildApprovePayslipForm(rows: ReadonlyArray<PayslipApprovalRow>): FormConfig {
  if (rows.length > 1) {
    return {
      id: "approve-payslip-bulk",
      title: "Approve Payslips for Export",
      description: `Approve ${rows.length} selected draft payslips using each payslip's own gross and net wages. To adjust wages, approve one payslip at a time.`,
      submitLabel: "Approve for export",
      size: "sm",
      sections: [],
    }
  }

  return {
    id: "approve-payslip",
    title: "Approve Payslip for Export",
    submitLabel: "Approve for export",
    sections: [
      {
        id: "wages",
        fields: [
          {
            id: "gross-wage",
            type: "number",
            name: "grossWage",
            label: "Proposed gross wage",
            width: "1/2",
          },
          {
            id: "net-wage",
            type: "number",
            name: "netWage",
            label: "Proposed net wage",
            width: "1/2",
          },
        ],
      },
    ],
  }
}

/**
 * Builds `confirmPayslip` mutation payloads for the selected draft payslips.
 * In bulk mode (`rows.length > 1`), form-level wage inputs are always ignored and
 * every payslip retains its own recorded gross and net wages.
 */
export function buildConfirmPayslipPayloads(
  rows: ReadonlyArray<PayslipApprovalRow>,
  formData: FormValues,
): ConfirmPayslipPayload[] {
  const isBulk = rows.length > 1
  const grossOverride = isBulk ? undefined : parseOptionalWageOverride(formData.grossWage)
  const netOverride = isBulk ? undefined : parseOptionalWageOverride(formData.netWage)

  return rows.map((row) => ({
    payslipId: Number(row.id),
    grossWage: grossOverride ?? rowWage(row, "grossWage", "gross_wage"),
    netWage: netOverride ?? rowWage(row, "netWage", "net_wage"),
    calculationSource: "manual",
  }))
}
