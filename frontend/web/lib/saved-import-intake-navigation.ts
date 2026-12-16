import type { SubmittedRowEntity } from "@lumiere/query-hooks/hooks/csv-import-request"
import type { ImportPreparationSection } from "./import-preparation"
import { preparationTargetFields } from "./import-preparation-editor"

type ImportGoal = ImportPreparationSection["targetEntity"]

/** A module may suggest a preparation destination. The operator still chooses and saves source rules. */
export function readSavedImportGoal(search: string): ImportGoal | undefined {
  const values = new URLSearchParams(search).getAll("importGoal")
  const value = values.length === 1 ? values[0] : undefined
  return value && Object.hasOwn(preparationTargetFields, value)
    ? (value as ImportGoal)
    : undefined
}

export function savedImportIntakeHref(goal?: ImportGoal): string {
  const params = new URLSearchParams({ section: "imports" })
  if (goal && Object.hasOwn(preparationTargetFields, goal))
    params.set("importGoal", goal)
  return "/settings?" + params.toString() + "#start-import"
}

/** The link only suggests a destination. The task owner authorizes preparation
 * and dispatch again under the operating company on every request. */
export function savedImportActions(
  entity: SubmittedRowEntity,
  ready: boolean,
  checkPermission: (
    resource: string,
    action: "read" | "create",
  ) => { allowed: boolean },
  label: string,
  navigate: (href: string) => void,
) {
  const resource = entity === "hr_payslip" ? "hr_payroll" : entity
  if (
    !ready ||
    !checkPermission("module:settings", "read").allowed ||
    !checkPermission(resource, "create").allowed
  )
    return []
  return [
    {
      id: `saved-import-${entity}`,
      label,
      permission: { resource, action: "create" as const },
      onClick: () => navigate(savedImportIntakeHref(entity)),
    },
  ]
}
