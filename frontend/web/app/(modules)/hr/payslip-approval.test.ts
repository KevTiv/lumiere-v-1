import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildApprovePayslipForm, buildConfirmPayslipPayloads } from "./payslip-approval"

describe("payslip approval form and bulk payload handling", () => {
  const singleRow = [{ id: 101, grossWage: 4000, netWage: 3100 }]
  const multipleRows = [
    { id: 101, grossWage: 4000, netWage: 3100 },
    { id: 102, gross_wage: 6500, net_wage: 4950 },
  ]

  it("shows wage override fields when exactly one payslip is selected", () => {
    const form = buildApprovePayslipForm(singleRow)
    const fieldNames = form.sections.flatMap((section) => section.fields.map((field) => field.name))

    assert.equal(form.id, "approve-payslip")
    assert.deepEqual(fieldNames, ["grossWage", "netWage"])
  })

  it("omits wage override fields when multiple payslips are selected", () => {
    const form = buildApprovePayslipForm(multipleRows)
    const fieldNames = form.sections.flatMap((section) => section.fields.map((field) => field.name))

    assert.equal(form.id, "approve-payslip-bulk")
    assert.deepEqual(fieldNames, [])
    assert.ok(form.description?.includes("2 selected draft payslips"))
  })

  it("applies typed wage overrides in single-payslip mode and falls back when blank", () => {
    assert.deepEqual(
      buildConfirmPayslipPayloads(singleRow, { grossWage: 4200, netWage: 3300 }),
      [
        {
          payslipId: 101,
          grossWage: 4200,
          netWage: 3300,
          calculationSource: "manual",
        },
      ],
    )

    assert.deepEqual(
      buildConfirmPayslipPayloads(singleRow, { grossWage: "", netWage: "" }),
      [
        {
          payslipId: 101,
          grossWage: 4000,
          netWage: 3100,
          calculationSource: "manual",
        },
      ],
    )
  })

  it("never overwrites individual payslip wages in bulk mode even if wage inputs are present", () => {
    assert.deepEqual(
      buildConfirmPayslipPayloads(multipleRows, { grossWage: 9999, netWage: 8888 }),
      [
        {
          payslipId: 101,
          grossWage: 4000,
          netWage: 3100,
          calculationSource: "manual",
        },
        {
          payslipId: 102,
          grossWage: 6500,
          netWage: 4950,
          calculationSource: "manual",
        },
      ],
    )
  })
})
