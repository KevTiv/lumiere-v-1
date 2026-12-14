import type { CreateEmployeeParams } from "@lumiere/stdb/types"

/** The edit mapper checks for omission before applying the create form's default. */
export function employmentTypeFromForm(value: unknown): CreateEmployeeParams["employmentType"] {
  const tag = String(value ?? "FullTime")
  if (tag === "PartTime" || tag === "Contract" || tag === "Intern") return { tag }
  return { tag: "FullTime" }
}
