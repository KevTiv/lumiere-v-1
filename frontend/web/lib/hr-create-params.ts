import type {
  CreateContractParams,
  CreateDepartmentParams,
  CreateEmployeeParams,
  CreateJobPositionParams,
  CreateLeaveRequestParams,
  CreateLeaveTypeParams,
  CreatePayrollStructureParams,
  CreatePayslipParams,
  CreateSalaryRuleParams,
} from "@lumiere/stdb/types"
import type { Timestamp } from "spacetimedb"

import {
  formValue,
  optionalBigIntU64,
  optionalTimestampFromForm,
  optionalTrimmedString,
  requiredTimestampFromForm,
} from "@lumiere/erp-shared/form-coercion"
import { employmentTypeFromForm } from "./hr-form-values"
import { currencyIdFromLookup } from "./operating-company-currency"

export function toCreateEmployeeParams(
  formData: Record<string, unknown>,
): Partial<CreateEmployeeParams> {
  return {
    name: String(formData.name ?? ""),
    jobId: undefined,
    departmentId: optionalBigIntU64(formData.departmentId),
    employmentType: employmentTypeFromForm(formData.employmentType),
    workEmail: optionalTrimmedString(formData.workEmail),
    employeeNumber: undefined,
    jobTitle: optionalTrimmedString(formData.jobTitle),
    parentId: undefined,
    coachId: undefined,
    workPhone: optionalTrimmedString(formData.workPhone),
    mobilePhone: undefined,
    workLocation: optionalTrimmedString(formData.workLocation),
    dateHired: optionalTimestampFromForm(formData.dateHired),
    gender: undefined,
    birthday: undefined,
    marital: undefined,
    emergencyContact: undefined,
    emergencyPhone: undefined,
    barcode: undefined,
    pin: undefined,
    imageUrl: undefined,
    color: undefined,
    isActive: true,
    metadata: undefined,
  }
}

export function toCreateLeaveRequestParams(
  formData: Record<string, unknown>,
): Partial<CreateLeaveRequestParams> | null {
  const employeeId = optionalBigIntU64(formData.employeeId)
  const leaveTypeId = optionalBigIntU64(formData.leaveTypeId)
  const dateFrom = requiredTimestampFromForm(formData.dateFrom)
  const dateTo = requiredTimestampFromForm(formData.dateTo)
  if (employeeId === undefined || leaveTypeId === undefined || dateFrom === null || dateTo === null) {
    return null
  }

  return {
    employeeId,
    leaveTypeId,
    dateFrom,
    dateTo,
    numberOfDays: Number(formData.numberOfDays ?? 0),
    notes: optionalTrimmedString(formData.notes),
    name: undefined,
    managerId: undefined,
  }
}

export function toCreateContractParams(
  formData: Record<string, unknown>,
  currencyId: unknown,
): Partial<CreateContractParams> | null {
  const employeeId = optionalBigIntU64(formData.employeeId)
  const parsedCurrencyId = optionalBigIntU64(currencyIdFromLookup(currencyId))
  const dateStart = requiredTimestampFromForm(formData.dateStart)
  if (employeeId === undefined || parsedCurrencyId === undefined || dateStart === null) return null

  return {
    employeeId,
    name: String(formData.name ?? ""),
    dateStart,
    wage: Number(formData.wage ?? 0),
    currencyId: parsedCurrencyId,
    jobId: undefined,
    departmentId: undefined,
    dateEnd: optionalTimestampFromForm(formData.dateEnd),
    notes: undefined,
  }
}

export function toCreatePayslipParams(
  formData: Record<string, unknown>,
): Partial<CreatePayslipParams> | null {
  const employeeId = optionalBigIntU64(formData.employeeId)
  const structId = optionalBigIntU64(formData.structId)
  const dateFrom = requiredTimestampFromForm(formData.dateFrom)
  const dateTo = requiredTimestampFromForm(formData.dateTo)
  if (employeeId === undefined || structId === undefined || dateFrom === null || dateTo === null) {
    return null
  }

  return {
    employeeId,
    structId,
    dateFrom,
    dateTo,
    basicWage: Number(formData.basicWage ?? 0),
    contractId: optionalBigIntU64(formData.contractId),
    notes: undefined,
  }
}

export function toCreateJobPositionParams(
  formData: Record<string, unknown>,
): Partial<CreateJobPositionParams> {
  return {
    name: String(formData.name ?? ""),
    departmentId: optionalBigIntU64(formData.departmentId),
    expectedEmployees: Number(formData.expectedEmployees ?? 1),
    description: undefined,
    requirements: undefined,
    state: String(formData.state ?? "recruit"),
    isActive: true,
  }
}

export function toCreateDepartmentParams(
  formData: Record<string, unknown>,
): Partial<CreateDepartmentParams> {
  return {
    name: String(formData.name ?? ""),
    parentId: optionalBigIntU64(formData.parentId),
    completeName: undefined,
    managerId: optionalBigIntU64(formData.managerId),
    note: optionalTrimmedString(formData.note),
    isActive: true,
    color: undefined,
  }
}

export function toCreateLeaveTypeParams(
  formData: Record<string, unknown>,
): CreateLeaveTypeParams {
  return {
    name: String(formData.name ?? "").trim(),
    allocationType: String(formValue(formData, "allocationType", "allocation_type") ?? "fixed"),
    maxLeaves: Number(formValue(formData, "maxLeaves", "max_leaves") ?? 0),
    code: optionalTrimmedString(formData.code),
    color:
      formData.color != null && String(formData.color).trim() !== ""
        ? Math.trunc(Number(formData.color))
        : undefined,
    validityStart: optionalTimestampFromForm(formValue(formData, "validityStart", "validity_start")),
    validityStop: optionalTimestampFromForm(formValue(formData, "validityStop", "validity_stop")),
    isActive: formData.isActive !== false && formData.is_active !== false,
  }
}

export function toCreatePayrollStructureParams(
  formData: Record<string, unknown>,
): CreatePayrollStructureParams {
  return {
    name: String(formData.name ?? "").trim(),
    type: String(formData.type ?? formData.type_ ?? "regular"),
    isActive: formData.isActive !== false && formData.is_active !== false,
  }
}

export function toCreateSalaryRuleParams(
  formData: Record<string, unknown>,
): CreateSalaryRuleParams | null {
  const structureId = optionalBigIntU64(formValue(formData, "structureId", "structure_id"))
  if (structureId === undefined) return null
  return {
    name: String(formData.name ?? "").trim(),
    code: String(formData.code ?? "").trim(),
    structureId,
    category: String(formData.category ?? ""),
    conditionType: String(formValue(formData, "conditionType", "condition_type") ?? "none"),
    amountType: String(formValue(formData, "amountType", "amount_type") ?? "fixed"),
    amountFix: Number(formValue(formData, "amountFix", "amount_fix") ?? 0),
    amountPercentage: Number(formValue(formData, "amountPercentage", "amount_percentage") ?? 0),
    sequence: Math.max(0, Math.trunc(Number(formData.sequence ?? 10))),
    isActive: formData.isActive !== false && formData.is_active !== false,
  }
}

export function toCreateAttendancePunchParams(
  formData: Record<string, unknown>,
): {
  employeeId: bigint
  checkIn: Timestamp
  checkOut?: Timestamp
  source: string
} | null {
  const employeeId = optionalBigIntU64(formData.employeeId)
  const checkIn = requiredTimestampFromForm(formData.checkIn)
  if (employeeId === undefined || checkIn === null) return null
  const source = optionalTrimmedString(formData.source) ?? "manual"
  const checkOut = optionalTimestampFromForm(formData.checkOut)
  return {
    employeeId,
    checkIn,
    checkOut,
    source,
  }
}
