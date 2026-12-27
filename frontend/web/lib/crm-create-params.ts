/**
 * Maps CRM quick-action form payloads to reducer param bodies (hooks merge defaults + JSON).
 */

import type {
  ConvertLeadParams,
  ConvertOpportunityParams,
  CreateActivityParams,
  CrmActivityTarget,
  CreateContactParams,
  CreateLeadParams,
  CreateOpportunityParams,
  CreateUtmCampaignParams,
  CreateUtmMediumParams,
  CreateUtmSourceParams,
} from "@lumiere/stdb/types"
import { finiteNumberFromForm, optionalTimestampFromForm, optionalTrimmedString } from "@lumiere/erp-shared/form-coercion"
import { recordIdFromForm } from "@lumiere/erp-shared/u64"
import { parseU64IdList } from "@/lib/id-list"

/**
 * Lead form uses contact-centric field names; `name` is the lead title required by `create_lead`.
 * Defaults (priority, state, tagIds) are applied in `useCreateLead`.
 */
export function toCreateLeadParams(formData: Record<string, unknown>): Partial<CreateLeadParams> | null {
  const contactName = optionalTrimmedString(formData.contactName)
  if (!contactName) return null

  const partnerName = optionalTrimmedString(formData.partnerName)

  const stateRaw = optionalTrimmedString(formData.state)
  const stageId = recordIdFromForm(formData.stageId)
  const teamId = recordIdFromForm(formData.teamId)
  if (stageId === null || teamId === null) return null

  return {
    name: contactName,
    expectedRevenue: finiteNumberFromForm(formData.expectedRevenue, 0),
    probability: finiteNumberFromForm(formData.probability, 0),
    state: stateRaw,
    email: optionalTrimmedString(formData.emailFrom),
    phone: optionalTrimmedString(formData.phone),
    companyName: partnerName,
    contactName,
    description: optionalTrimmedString(formData.description),
    stageId,
    teamId,
    metadata: optionalTrimmedString(formData.metadata),
  }
}

/** Defaults (isWon, isLost, tagIds, companyId) merged in `useCreateOpportunity`. */
export function toCreateOpportunityParams(formData: Record<string, unknown>): Partial<CreateOpportunityParams> | null {
  const name = optionalTrimmedString(formData.name)
  if (!name) return null

  const stageId = recordIdFromForm(formData.stageId)
  if (stageId == null) return null

  const partnerId = recordIdFromForm(formData.partnerId)
  if (partnerId === null) return null

  const priority = optionalTrimmedString(formData.priority) ?? "Medium"

  const rawDeadline = formData.dateDeadline
  const dateDeadline = optionalTimestampFromForm(rawDeadline)

  const out: Partial<CreateOpportunityParams> = {
    name,
    expectedRevenue: finiteNumberFromForm(formData.expectedRevenue, 0),
    probability: finiteNumberFromForm(formData.probability, 0),
    stageId,
    partnerId,
    priority,
    dateDeadline,
    color: optionalTrimmedString(formData.color),
    description: optionalTrimmedString(formData.description),
    metadata: optionalTrimmedString(formData.metadata),
  }
  return out
}

/** Defaults (flags, ranks) merged in `useCreateContact`. */
export function toCreateContactParams(formData: Record<string, unknown>): Partial<CreateContactParams> | null {
  const name = optionalTrimmedString(formData.name)
  if (!name) return null

  const isCompany = Boolean(formData.isCompany)

  return {
    name,
    type: isCompany ? "company" : "contact",
    email: optionalTrimmedString(formData.email),
    phone: optionalTrimmedString(formData.phone),
    isCustomer: !isCompany,
    city: optionalTrimmedString(formData.city),
    zip: optionalTrimmedString(formData.zip),
    color: optionalTrimmedString(formData.color),
    description: optionalTrimmedString(formData.description),
    metadata: optionalTrimmedString(formData.metadata),
  }
}

export function toCreateActivityParams(
  formData: Record<string, unknown>,
): Partial<CreateActivityParams> | null {
  const summary = optionalTrimmedString(formData.summary)
  if (!summary) return null

  const activityTypeId = recordIdFromForm(formData.activityTypeId)
  const dateDeadline = optionalTimestampFromForm(formData.dateDeadline)
  if (activityTypeId == null || !dateDeadline) return null

  const resModel = optionalTrimmedString(formData.resModel)?.toLowerCase()
  const resIdNum = recordIdFromForm(formData.resId)

  const targetTag: CrmActivityTarget["tag"] | undefined =
    resModel === "contact"
      ? "Contact"
      : resModel === "lead"
        ? "Lead"
        : resModel === "opportunity"
          ? "Opportunity"
          : undefined

  // An incomplete target must not silently turn a follow-up into an unlinked activity.
  if ((resModel || resIdNum !== undefined) && (!targetTag || resIdNum == null)) return null
  const target = targetTag && resIdNum != null ? { tag: targetTag, value: resIdNum } : undefined

  return {
    activityTypeId,
    summary,
    note: optionalTrimmedString(formData.note),
    dateDeadline,
    target,
  }
}

export function toConvertLeadParams(formData: Record<string, unknown>): ConvertLeadParams | null {
  const createContact = Boolean(formData.createContact)
  const createOpportunity = Boolean(formData.createOpportunity)
  if (!createContact && !createOpportunity) return null
  let opportunityStageId: ConvertLeadParams["opportunityStageId"]
  if (createOpportunity) {
    const sid = recordIdFromForm(formData.opportunityStageId)
    if (sid == null) return null
    opportunityStageId = sid
  } else {
    opportunityStageId = undefined
  }

  const companyId = recordIdFromForm(formData.companyId)
  if (companyId === null) return null

  return {
    createContact,
    createOpportunity,
    companyId,
    contactType: undefined,
    isVendor: undefined,
    isEmployee: undefined,
    isProspect: undefined,
    isPartner: undefined,
    customerRank: undefined,
    supplierRank: undefined,
    opportunityStageId,
    metadata: undefined,
  }
}

export function toConvertOpportunityParams(formData: Record<string, unknown>): ConvertOpportunityParams | null {
  const pricelistId = recordIdFromForm(formData.pricelistId)
  const warehouseId = recordIdFromForm(formData.warehouseId)
  if (pricelistId == null || warehouseId == null) return null
  return { pricelistId, warehouseId }
}

export function toCreateOpportunityLineParams(
  formData: Record<string, unknown>,
): import("@lumiere/stdb/types").CreateOpportunityLineParams | null {
  const productId = recordIdFromForm(formData.productId)
  const uomId = recordIdFromForm(formData.uomId)
  const quantity = Number(formData.quantity)
  const priceUnit = Number(formData.priceUnit)
  if (
    productId == null ||
    uomId == null ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isFinite(priceUnit) ||
    priceUnit < 0
  ) {
    return null
  }

  const discountRaw = formData.discount
  const discount =
    discountRaw === "" || discountRaw == null ? 0 : Number(discountRaw)
  if (!Number.isFinite(discount) || discount < 0 || discount > 100) return null

  const sequenceRaw = formData.sequence
  const sequence =
    sequenceRaw === "" || sequenceRaw == null
      ? 10
      : Math.trunc(Number(sequenceRaw))

  return {
    productId,
    name: optionalTrimmedString(formData.name),
    quantity,
    uomId,
    priceUnit,
    discount,
    taxIds: parseU64IdList(formData.taxIds),
    sequence,
    metadata: optionalTrimmedString(formData.metadata),
  }
}

export function toCreateUtmCampaignParams(
  name: string,
  isActive = true,
): CreateUtmCampaignParams {
  return { name: name.trim(), isActive }
}

export function toCreateUtmMediumParams(name: string, isActive = true): CreateUtmMediumParams {
  return { name: name.trim(), isActive }
}

export function toCreateUtmSourceParams(name: string, isActive = true): CreateUtmSourceParams {
  return { name: name.trim(), isActive }
}
