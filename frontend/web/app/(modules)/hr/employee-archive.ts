import type { TFunction } from "i18next"
import type { FormConfig } from "@lumiere/ui"
import type { FormValues } from "@lumiere/ui/lib/form-types"

export interface EmployeeArchiveRow {
  id?: unknown
  Id?: unknown
  name?: unknown
  workEmail?: unknown
  work_email?: unknown
  isActive?: unknown
  is_active?: unknown
  deletedAt?: unknown
  deleted_at?: unknown
}

export type OffboardingItemKey = "assets_returned" | "access_revoked" | "docs_collected"

export interface EmployeeArchivePlanEntry {
  employeeId: number
  employeeName: string
  completedItems: OffboardingItemKey[]
  terminationDate?: Date
  overrideIncompleteChecklist: boolean
  overrideReason?: string
}

function unwrapPresent(value: unknown): unknown {
  if (value && typeof value === "object") {
    if ("some" in value) return (value as { some: unknown }).some
    if ("none" in value) return null
  }
  return value
}

export function employeeDisplayName(row: EmployeeArchiveRow, fallback?: string): string {
  const name = typeof row.name === "string" ? row.name.trim() : ""
  if (name) return name
  const email = typeof row.workEmail === "string"
    ? row.workEmail.trim()
    : typeof row.work_email === "string"
      ? row.work_email.trim()
      : ""
  if (email) return email
  const id = row.id ?? row.Id
  if (id != null && String(id).trim() !== "") return `Employee #${String(id)}`
  return fallback ?? "Employee"
}

export function isEmployeeActiveRow(row: EmployeeArchiveRow): boolean {
  const rawActive = row.isActive ?? row.is_active
  const deletedAt = unwrapPresent(row.deletedAt ?? row.deleted_at)
  if (deletedAt != null && deletedAt !== "") return false
  return rawActive === true
}

export function canArchiveEmployeeRow(row: EmployeeArchiveRow): boolean {
  const id = Number(row.id ?? row.Id)
  return Number.isSafeInteger(id) && id > 0 && isEmployeeActiveRow(row)
}

export function buildArchiveEmployeeForm(rows: readonly EmployeeArchiveRow[], t: TFunction): FormConfig {
  const primary = rows[0] ?? {}
  const name = employeeDisplayName(primary)
  const isSingle = rows.length <= 1
  const names = rows.map((row) => employeeDisplayName(row)).join(", ")

  return {
    id: "archive-employee",
    title: isSingle
      ? t("hr.employees.archive.titleSingle", {
          name,
          defaultValue: "Archive {{name}}",
        })
      : t("hr.employees.archive.titleMultiple", {
          count: rows.length,
          defaultValue: "Archive {{count}} employees",
        }),
    description: isSingle
      ? t("hr.employees.archive.descriptionSingle", {
          name,
          defaultValue:
            "Confirm archiving {{name}}. This marks them inactive, records their termination date, and removes them from active headcount.",
        })
      : t("hr.employees.archive.descriptionMultiple", {
          names,
          defaultValue:
            "Confirm archiving {{names}}. This marks these employees inactive, records their termination date, and removes them from active headcount.",
        }),
    submitLabel: isSingle
      ? t("hr.employees.archive.submitSingle", {
          name,
          defaultValue: "Archive {{name}}",
        })
      : t("hr.employees.archive.action", { defaultValue: "Archive employee" }),
    sections: [
      {
        id: "offboarding",
        title: t("hr.employees.archive.offboardingTitle", {
          defaultValue: "Offboarding checklist",
        }),
        description: t("hr.employees.archive.offboardingDescription", {
          defaultValue:
            "Complete assets, access, and documents before archiving. Any unchecked item requires an override reason.",
        }),
        fields: [
          {
            id: "assets-returned",
            type: "switch",
            name: "assetsReturned",
            label: t("hr.employees.archive.assetsReturned", {
              defaultValue: "Assets returned",
            }),
            defaultValue: true,
            width: "1/2",
          },
          {
            id: "access-revoked",
            type: "switch",
            name: "accessRevoked",
            label: t("hr.employees.archive.accessRevoked", {
              defaultValue: "Access revoked",
            }),
            defaultValue: true,
            width: "1/2",
          },
          {
            id: "docs-collected",
            type: "switch",
            name: "docsCollected",
            label: t("hr.employees.archive.docsCollected", {
              defaultValue: "Docs collected",
            }),
            defaultValue: true,
            width: "1/2",
          },
          {
            id: "override-reason",
            type: "text",
            name: "overrideReason",
            label: t("hr.employees.archive.overrideReason", {
              defaultValue: "Override reason (if checklist incomplete)",
            }),
          },
          {
            id: "termination-date",
            type: "date",
            name: "terminationDate",
            label: t("hr.employees.archive.terminationDate", {
              defaultValue: "Termination date",
            }),
          },
        ],
      },
    ],
  }
}

export function buildArchiveEmployeeExecutionPlan(
  rows: readonly EmployeeArchiveRow[],
  formData: FormValues,
  messages?: {
    alreadyArchived?: string
    overrideRequired?: string
    invalidDate?: string
  },
): EmployeeArchivePlanEntry[] {
  if (rows.length === 0 || rows.some((row) => !canArchiveEmployeeRow(row))) {
    throw new Error(
      messages?.alreadyArchived ??
        "Only active employees can be archived. Refresh the employee list and try again.",
    )
  }

  const assetsReturned = formData.assetsReturned !== false
  const accessRevoked = formData.accessRevoked !== false
  const docsCollected = formData.docsCollected !== false
  const allComplete = assetsReturned && accessRevoked && docsCollected
  const overrideReason =
    formData.overrideReason != null && String(formData.overrideReason).trim() !== ""
      ? String(formData.overrideReason).trim()
      : undefined

  if (!allComplete && !overrideReason) {
    throw new Error(
      messages?.overrideRequired ??
        "Enter an override reason when any offboarding checklist item is unchecked.",
    )
  }

  let terminationDate: Date | undefined
  if (formData.terminationDate != null && String(formData.terminationDate).trim() !== "") {
    const parsed = new Date(String(formData.terminationDate))
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(
        messages?.invalidDate ?? "Enter a valid termination date before archiving.",
      )
    }
    terminationDate = parsed
  }

  const completedItems: OffboardingItemKey[] = [
    ...(assetsReturned ? (["assets_returned"] as const) : []),
    ...(accessRevoked ? (["access_revoked"] as const) : []),
    ...(docsCollected ? (["docs_collected"] as const) : []),
  ]

  return rows.map((row) => ({
    employeeId: Number(row.id ?? row.Id),
    employeeName: employeeDisplayName(row),
    completedItems,
    terminationDate,
    overrideIncompleteChecklist: !allComplete,
    overrideReason: !allComplete ? overrideReason : undefined,
  }))
}
