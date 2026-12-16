/**
 * Maps CRM edit / lifecycle form payloads to UpdateOpportunityParams.
 */

import type {
  UpdateContactCategoryParams,
  UpdateContactCoreParams,
  UpdateOpportunityParams,
} from "@lumiere/stdb/types"
import type {
  UpdateContactAddressParams,
  UpdateContactBusinessParams,
  UpdateContactDetailsParams,
  UpdateLeadParams,
} from "@lumiere/query-hooks/hooks/crm-params-merge"
import { finiteNumberFromForm, optionalTimestampFromForm, optionalTrimmedString } from "@lumiere/erp-shared/form-coercion"
import { recordIdFromForm } from "@lumiere/erp-shared/u64"

/** Convert SpacetimeDB timestamp (or wire value) to `<input type="date">` value. */
export function timestampToDateInputValue(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "object" && "microsSinceUnixEpoch" in v) {
    const micros = BigInt(String((v as { microsSinceUnixEpoch: unknown }).microsSinceUnixEpoch))
    return new Date(Number(micros / 1000n)).toISOString().slice(0, 10)
  }
  if (typeof v === "number" || typeof v === "bigint") {
    const micros = typeof v === "bigint" ? v : BigInt(Math.trunc(v))
    return new Date(Number(micros / 1000n)).toISOString().slice(0, 10)
  }
  const s = String(v).trim()
  if (s === "") return ""
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10)
}

export function toUpdateOpportunityStageParams(
  formData: Record<string, unknown>,
): Partial<UpdateOpportunityParams> | null {
  const stageId = recordIdFromForm(formData.stageId)
  if (stageId == null) return null
  return { stageId }
}

export function toUpdateOpportunityParams(
  formData: Record<string, unknown>,
): Partial<UpdateOpportunityParams> | null {
  const out: Partial<UpdateOpportunityParams> = {}

  const expectedRevenueRaw = formData.expectedRevenue
  if (expectedRevenueRaw != null && String(expectedRevenueRaw).trim() !== "") {
    out.expectedRevenue = finiteNumberFromForm(expectedRevenueRaw, 0)
  }

  const stageId = recordIdFromForm(formData.stageId)
  const partnerId = recordIdFromForm(formData.partnerId)
  if (stageId === null || partnerId === null) return null
  if (stageId !== undefined) out.stageId = stageId
  if (partnerId !== undefined) out.partnerId = partnerId

  const description = optionalTrimmedString(formData.description)
  if (description !== undefined) out.description = description

  const dateDeadline = optionalTimestampFromForm(formData.dateDeadline)
  if (dateDeadline !== undefined) out.dateDeadline = dateDeadline

  return Object.keys(out).length > 0 ? out : null
}

function patchFromForm(
  formData: Record<string, unknown>,
  fields: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of fields) {
    if (!(key in formData)) continue
    const raw = formData[key]
    if (raw === "" || raw == null) continue
    if (typeof raw === "boolean") {
      out[key] = raw
      continue
    }
    if (key === "employeesCount") {
      const n = Number(raw)
      if (Number.isFinite(n)) out[key] = Math.trunc(n)
      continue
    }
    if (key === "expectedRevenue" || key === "probability" || key === "annualRevenue") {
      const n = Number(raw)
      if (Number.isFinite(n)) out[key] = n
      continue
    }
    const s = optionalTrimmedString(raw)
    if (s !== undefined) out[key] = s
  }
  return out
}

export function toUpdateContactParams(
  formData: Record<string, unknown>,
): Partial<UpdateContactCoreParams> | null {
  const out = patchFromForm(formData, [
    "name",
    "email",
    "phone",
    "mobile",
    "isCustomer",
    "isVendor",
    "isProspect",
    "isPartner",
  ]) as Partial<UpdateContactCoreParams>
  return Object.keys(out).length > 0 ? out : null
}

export function toUpdateContactAddressParams(
  formData: Record<string, unknown>,
): Partial<UpdateContactAddressParams> | null {
  const out = patchFromForm(formData, [
    "street",
    "street2",
    "city",
    "stateCode",
    "zip",
    "countryCode",
  ]) as Partial<UpdateContactAddressParams>
  return Object.keys(out).length > 0 ? out : null
}

export function toUpdateContactBusinessParams(
  formData: Record<string, unknown>,
): Partial<UpdateContactBusinessParams> | null {
  const out = patchFromForm(formData, [
    "taxId",
    "companyRegistry",
    "industry",
    "employeesCount",
    "annualRevenue",
  ]) as Partial<UpdateContactBusinessParams>
  return Object.keys(out).length > 0 ? out : null
}

export function toUpdateContactDetailsParams(
  formData: Record<string, unknown>,
): Partial<UpdateContactDetailsParams> | null {
  const out = patchFromForm(formData, [
    "firstName",
    "lastName",
    "title",
    "emailSecondary",
    "fax",
    "website",
    "description",
    "color",
  ]) as Partial<UpdateContactDetailsParams>
  return Object.keys(out).length > 0 ? out : null
}

/** Scoped to the "Edit Lead Details" modal's fields; feeds into `useUpdateLead` (CRM-RI-004). */
export function toUpdateLeadDetailsParams(
  formData: Record<string, unknown>,
): Partial<UpdateLeadParams> | null {
  const out = patchFromForm(formData, [
    "contactName",
    "title",
    "website",
    "industry",
    "referredBy",
    "description",
  ]) as Partial<UpdateLeadParams>
  return Object.keys(out).length > 0 ? out : null
}

/** Scoped to the "Edit Lead Address" modal's fields; feeds into `useUpdateLead` (CRM-RI-004). */
export function toUpdateLeadAddressParams(
  formData: Record<string, unknown>,
): Partial<UpdateLeadParams> | null {
  const out = patchFromForm(formData, [
    "street",
    "city",
    "zip",
    "countryCode",
  ]) as Partial<UpdateLeadParams>
  return Object.keys(out).length > 0 ? out : null
}

/** Scoped to the "Edit Lead Revenue" modal's fields; feeds into `useUpdateLead` (CRM-RI-004). */
export function toUpdateLeadRevenueParams(
  formData: Record<string, unknown>,
): Partial<UpdateLeadParams> | null {
  const expectedRevenue = Number(formData.expectedRevenue ?? 0)
  const probability = Number(formData.probability ?? 0)
  if (!Number.isFinite(expectedRevenue) || !Number.isFinite(probability)) return null
  return { expectedRevenue, probability }
}

export function toCreateContactTagParamsFromForm(
  formData: Record<string, unknown>,
): { name: string; color?: string; description?: string } | null {
  const name = optionalTrimmedString(formData.name)
  if (!name) return null
  return {
    name,
    color: optionalTrimmedString(formData.color),
    description: optionalTrimmedString(formData.description),
  }
}

export function toCreateContactCategoryParamsFromForm(
  formData: Record<string, unknown>,
): { name: string; color?: string; parentId?: bigint; isActive: boolean } | null {
  const name = optionalTrimmedString(formData.name)
  if (!name) return null
  const parentId = recordIdFromForm(formData.parentId)
  if (parentId === null) return null
  return {
    name,
    color: optionalTrimmedString(formData.color),
    parentId,
    isActive: formData.isActive !== false,
  }
}

/**
 * Scoped to the "Edit contact category" modal (CRM-RI-014). Like the sibling
 * `toUpdateContact*` helpers, an empty/blank field is treated as "not
 * touched" rather than "clear" — this codebase does not yet expose explicit
 * clearing through these simple edit forms (see `patchFromForm`).
 */
export function toUpdateContactCategoryParamsFromForm(
  formData: Record<string, unknown>,
): Partial<UpdateContactCategoryParams> | null {
  const out: Partial<UpdateContactCategoryParams> = {}
  const name = optionalTrimmedString(formData.name)
  if (name !== undefined) out.name = name
  const color = optionalTrimmedString(formData.color)
  if (color !== undefined) out.color = color
  const parentId = recordIdFromForm(formData.parentId)
  if (parentId === null) return null
  if (parentId !== undefined) out.parentId = parentId
  if (typeof formData.isActive === "boolean") out.isActive = formData.isActive
  return Object.keys(out).length > 0 ? out : null
}

export function toCreateContactSegmentParamsFromForm(formData: Record<string, unknown>): {
  name: string
  isDynamic: boolean
  isActive: boolean
  description?: string
  domain?: string
} | null {
  const name = optionalTrimmedString(formData.name)
  if (!name) return null
  return {
    name,
    isDynamic: Boolean(formData.isDynamic),
    isActive: formData.isActive !== false,
    description: optionalTrimmedString(formData.description),
    domain: optionalTrimmedString(formData.domain),
  }
}
