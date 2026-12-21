import type {
  UpdateContractParams,
  UpdateDepartmentParams,
  UpdateEmployeeParams,
  UpdateJobPositionParams,
  UpdateLeaveTypeParams,
} from "@lumiere/stdb/types"
import type { Timestamp } from "spacetimedb"

import {
  optionalBigIntU64,
  optionalTimestampFromForm,
  optionalTrimmedString,
} from "@lumiere/erp-shared/form-coercion"
import { timestampToDateInputValue } from "@/lib/crm-update-params"
import { employmentTypeFromForm } from "./hr-form-values"

export function enumTag(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "object" && v !== null && "tag" in v) return String((v as { tag: unknown }).tag)
  return String(v)
}

export function rowIdString(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = row[key]
    if (v != null && String(v).trim() !== "") return String(v)
  }
  return ""
}

export function employeeRowToFormDefaults(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: String(row.name ?? ""),
    jobTitle: String(row.jobTitle ?? row.job_title ?? ""),
    departmentId: rowIdString(row, "departmentId", "department_id"),
    employmentType: enumTag(row.employmentType ?? row.employment_type),
    workEmail: String(row.workEmail ?? row.work_email ?? ""),
    workPhone: String(row.workPhone ?? row.work_phone ?? ""),
    workLocation: String(row.workLocation ?? row.work_location ?? ""),
  }
}

export function departmentRowToFormDefaults(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: String(row.name ?? ""),
    parentId: rowIdString(row, "parentId", "parent_id"),
    managerId: rowIdString(row, "managerId", "manager_id"),
    note: String(row.note ?? ""),
    isActive: row.isActive !== false && row.is_active !== false,
  }
}

export function jobPositionRowToFormDefaults(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: String(row.name ?? ""),
    departmentId: rowIdString(row, "departmentId", "department_id"),
    expectedEmployees: Number(row.expectedEmployees ?? row.expected_employees ?? 1),
    state: String(row.state ?? "recruit"),
    isActive: row.isActive !== false && row.is_active !== false,
  }
}

export function contractRowToFormDefaults(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: String(row.name ?? ""),
    wage: Number(row.wage ?? 0),
    dateEnd: timestampToDateInputValue(row.dateEnd ?? row.date_end),
    notes: String(row.notes ?? ""),
  }
}

export function leaveTypeRowToFormDefaults(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: String(row.name ?? ""),
    maxLeaves: Number(row.maxLeaves ?? row.max_leaves ?? 0),
    isActive: row.isActive !== false && row.is_active !== false,
  }
}

export function toUpdateEmployeeParams(
  formData: Record<string, unknown>,
): Partial<UpdateEmployeeParams> {
  const params: Partial<UpdateEmployeeParams> = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) params.name = name
  const jobTitle = optionalTrimmedString(formData.jobTitle)
  if (jobTitle !== undefined) params.jobTitle = jobTitle
  const departmentId = optionalBigIntU64(formData.departmentId)
  if (departmentId !== undefined) params.departmentId = departmentId
  const workEmail = optionalTrimmedString(formData.workEmail)
  if (workEmail !== undefined) params.workEmail = workEmail
  const workPhone = optionalTrimmedString(formData.workPhone)
  if (workPhone !== undefined) params.workPhone = workPhone
  const workLocation = optionalTrimmedString(formData.workLocation)
  if (workLocation !== undefined) params.workLocation = workLocation

  if (formData.employmentType == null || String(formData.employmentType) === "") {
    return params
  }

  return {
    ...params,
    employmentType: employmentTypeFromForm(formData.employmentType),
  }
}

export function toUpdateDepartmentParams(
  formData: Record<string, unknown>,
): Partial<UpdateDepartmentParams> {
  const params: Partial<UpdateDepartmentParams> = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) params.name = name
  const parentId = optionalBigIntU64(formData.parentId)
  if (parentId !== undefined) params.parentId = parentId
  const managerId = optionalBigIntU64(formData.managerId)
  if (managerId !== undefined) params.managerId = managerId
  const note = optionalTrimmedString(formData.note)
  if (note !== undefined) params.note = note
  if (typeof formData.isActive === "boolean") params.isActive = formData.isActive
  return params
}

export function toUpdateJobPositionParams(
  formData: Record<string, unknown>,
): Partial<UpdateJobPositionParams> {
  const params: Partial<UpdateJobPositionParams> = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) params.name = name
  const departmentId = optionalBigIntU64(formData.departmentId)
  if (departmentId !== undefined) params.departmentId = departmentId
  if (formData.expectedEmployees != null && String(formData.expectedEmployees) !== "") {
    params.expectedEmployees = Number(formData.expectedEmployees)
  }
  const state = optionalTrimmedString(formData.state)
  if (state !== undefined) params.state = state
  if (typeof formData.isActive === "boolean") params.isActive = formData.isActive
  return params
}

export function toUpdateContractParams(
  formData: Record<string, unknown>,
): Partial<UpdateContractParams> & {
  wageChangeReason?: string
  wageEffectiveFrom?: Timestamp
} {
  const params: Partial<UpdateContractParams> & {
    wageChangeReason?: string
    wageEffectiveFrom?: Timestamp
  } = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) params.name = name
  if (formData.wage != null && String(formData.wage) !== "") params.wage = Number(formData.wage)
  const wageEffectiveFrom = optionalTimestampFromForm(formData.wageEffectiveFrom)
  if (wageEffectiveFrom !== undefined) params.wageEffectiveFrom = wageEffectiveFrom
  const wageChangeReason = optionalTrimmedString(formData.wageChangeReason)
  if (wageChangeReason !== undefined) params.wageChangeReason = wageChangeReason
  const dateEnd = optionalTimestampFromForm(formData.dateEnd)
  if (dateEnd !== undefined) params.dateEnd = dateEnd
  const notes = optionalTrimmedString(formData.notes)
  if (notes !== undefined) params.notes = notes
  return params
}

export function toUpdateLeaveTypeParams(
  formData: Record<string, unknown>,
): Partial<UpdateLeaveTypeParams> {
  const params: Partial<UpdateLeaveTypeParams> = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) params.name = name
  if (formData.maxLeaves != null && String(formData.maxLeaves) !== "") {
    params.maxLeaves = Number(formData.maxLeaves)
  }
  if (typeof formData.isActive === "boolean") params.isActive = formData.isActive
  return params
}
