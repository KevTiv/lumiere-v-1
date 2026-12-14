import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { leaveRowState } from "./hr-states"
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import {
  labelFor,
  operationalDay,
  plusDays,
  scopedById,
  type CompanyScope,
} from "../../../components/operational-followups-model"

/** Expose only approved intervals and permitted employee names. Never carry the leave reason into an overview. */
export function absenceCalendar(
  leaves: readonly RowValueMap[],
  employees: readonly RowValueMap[],
  scope: CompanyScope,
  today: string,
) {
  const people = scopedById(employees, scope)
  const through = plusDays(today, 14)
  const absences = [...scopedById(leaves, scope)]
    .flatMap(([id, row]) => {
      if (
        leaveRowState(row) !== "Validated" ||
        unwrapEntityValue(getRowField(row, "deletedAt")) !== null
      )
        return []
      const employeeId = parseStrictU64(getRowField(row, "employeeId"))
      const employee = employeeId ? people.get(String(employeeId)) : undefined
      const from = operationalDay(getRowField(row, "dateFrom"))
      const to = operationalDay(getRowField(row, "dateTo"))
      if (!employee || !from || !to || to < from || from > through || to < today) return []
      return [{ id, employee: labelFor(employee, "name", String(employeeId)), from, to }]
    })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return {
    current: absences.filter((row) => row.from <= today),
    upcoming: absences.filter((row) => row.from > today),
  }
}
