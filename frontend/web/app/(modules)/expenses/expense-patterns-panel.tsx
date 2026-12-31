import { useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { kpiMoneySummary, type KpiMoneyRow } from "@/lib/kpi-money-summary"
import { expensePatterns, type ExpensePattern } from "./expense-patterns"

interface Props {
  orgId: bigint
  companyId: bigint
  rows: Parameters<typeof expensePatterns>[0]
  employees: Parameters<typeof expensePatterns>[1]
  currencies: readonly KpiMoneyRow[]
  locale?: string
  onReview: (id: string) => void
}

function Evidence({
  pattern,
  onReview,
  money,
}: {
  pattern: ExpensePattern
  onReview: Props["onReview"]
  money: (amount: number) => string
}) {
  const page = usePagedRows(pattern.entries, undefined, 6)
  return (
    <div className="space-y-2 py-2">
      {page.pageRows.map((entry) => (
        <Button
          key={entry.id}
          type="button"
          size="sm"
          variant="outline"
          className="mr-1 max-w-full whitespace-normal break-all"
          onClick={() => onReview(entry.id)}
        >
          #{entry.id} · {entry.day} · {money(entry.amount)}
        </Button>
      ))}
      <TablePager {...page} />
    </div>
  )
}

export function ExpensePatternsPanel({
  rows,
  employees,
  orgId,
  companyId,
  currencies,
  locale,
  onReview,
}: Props) {
  const { t } = useTranslation()
  const [departments, setDepartments] = useState(false)
  const patterns = useMemo(
    () => expensePatterns(rows, employees, orgId, companyId),
    [rows, employees, orgId, companyId],
  )
  const showDepartments = departments && employees.length > 0
  const page = usePagedRows(
    patterns?.filter((pattern) => (pattern.kind === "department") === showDepartments) ?? [],
    `${companyId}:${showDepartments}`,
    6,
  )
  if (!patterns) return <p role="status">{t("common.recordsUnavailable")}</p>
  const review = t("operationalWorkspaces.p1.expenseReview", { defaultValue: "Review expense patterns" })
  return (
    <section className={`${workspaceStyles.surface} min-w-0 space-y-3 p-(--panel-padding) text-sm`}>
      <div className={workspaceStyles.actions}>
        <Button
          type="button"
          size="sm"
          aria-pressed={!showDepartments}
          variant={showDepartments ? "outline" : "default"}
          onClick={() => setDepartments(false)}
        >
          {review}
        </Button>
        {employees.length > 0 && (
          <Button
            type="button"
            size="sm"
            aria-pressed={showDepartments}
            variant={showDepartments ? "default" : "outline"}
            onClick={() => setDepartments(true)}
          >
            {t("operationalWorkspaces.p1.departments", { defaultValue: "By current department" })}
          </Button>
        )}
      </div>
      <p className={workspaceStyles.sectionDescription}>
        {showDepartments
          ? t("operationalWorkspaces.p1.deptBasis", {
              defaultValue:
                "Loaded positive posted lines linked to current employee departments. Subtotals are separate by currency.",
            })
          : t("operationalWorkspaces.p1.expenseBasis", {
              defaultValue:
                "Loaded positive posted lines with the same employee, item, currency and merchant or description. Review the evidence before taking action.",
            })}
      </p>
      {page.total === 0 && (
        <p role="status">
          {t("operationalWorkspaces.p1.noPatterns", { defaultValue: "No matches in the available records." })}
        </p>
      )}
      <div className="divide-y">
        {page.pageRows.map((pattern) => {
          const head = pattern.entries[0]!
          const units = currencies.filter(
            (unit) =>
              String(unit.id) === head.currencyId &&
              (unit.organizationId == null || String(unit.organizationId) === String(orgId)),
          )
          function format(amounts: readonly number[]) {
            return kpiMoneySummary({
              rows: amounts.map((value) => ({ value, currencyId: head.currencyId })),
              currencies: units,
              rowsState: { status: "ready" },
              currenciesState: { status: "ready" },
              amount: (row) => row.value,
              currencyId: (row) => row.currencyId,
              locale,
            }).value
          }
          const money = (amount: number) =>
            format([amount]) ??
            `${amount.toLocaleString(locale, { maximumFractionDigits: 6 })} · #${head.currencyId}`
          const basis =
            pattern.kind === "duplicate"
              ? t("operationalWorkspaces.p1.duplicate", {
                  defaultValue: "Possible duplicate · same date and amount",
                })
              : pattern.kind === "repeated"
                ? t("operationalWorkspaces.p1.recurring", {
                    defaultValue: "Same amount in at least three months",
                  })
                : pattern.kind === "increase"
                  ? t("operationalWorkspaces.p1.increase", {
                      defaultValue: "At least twice the prior median of {{amount}}",
                      amount: money(pattern.reference!),
                    })
                  : t("operationalWorkspaces.p1.department", {
                      defaultValue: "Department #{{department}}",
                      department: pattern.departmentId,
                    })
          const amount =
            pattern.kind === "department"
              ? (format(pattern.entries.map((entry) => entry.amount)) ??
                t("expenses.workflowUi.amountUnavailable"))
              : money(head.amount)
          return (
            <details key={`${pattern.kind}:${head.id}`} className="py-2">
              <summary className="cursor-pointer wrap-anywhere pointer-coarse:min-h-11">
                <span className="font-medium">
                  {pattern.kind !== "department" && `${head.label} · `}
                  {amount}
                </span>{" "}
                · {basis}
              </summary>
              <Evidence pattern={pattern} onReview={onReview} money={money} />
            </details>
          )
        })}
      </div>
      <TablePager {...page} />
    </section>
  )
}
