/** Display aliases for the CRM tables; values come from their canonical source fields. */
interface LeadListSource {
  name: string
  contactName?: string | null
  companyName?: string | null
  partnerId?: number | string | bigint | null
  email?: string | null
  createdAt?: unknown
}

export function crmLeadListRow<T extends LeadListSource>(row: T, contacts: ReadonlyMap<string, string>) {
  return {
    ...row,
    contactName: row.contactName || row.name,
    partnerName: row.companyName || (row.partnerId == null ? undefined : contacts.get(String(row.partnerId))),
    emailFrom: row.email,
    createDate: row.createdAt,
  }
}

interface ContactListSource {
  name: string
  type?: string
  parentId?: number | string | bigint | null
}

export function crmContactListRow<T extends ContactListSource>(row: T, contacts: ReadonlyMap<string, string>) {
  const isCompany = row.type?.toLowerCase() === "company"
  return {
    ...row,
    isCompany: row.type == null ? undefined : isCompany,
    companyName: isCompany ? row.name : row.parentId == null ? undefined : contacts.get(String(row.parentId)),
  }
}

function unwrapOptionalId(value: unknown): string | undefined {
  if (value == null) return undefined
  if (typeof value === "object") {
    if ("some" in value) return unwrapOptionalId((value as { some: unknown }).some)
    if ("none" in value) return undefined
  }
  const s = String(value).trim()
  return s || undefined
}

interface OpportunityListSource {
  stageId?: unknown
  stage_id?: unknown
  partnerId?: unknown
  partner_id?: unknown
  contactId?: unknown
  contact_id?: unknown
  partnerName?: unknown
  contactName?: unknown
}

export function crmOpportunityListRow<T extends OpportunityListSource>(
  row: T,
  stages: ReadonlyMap<string, string>,
  contacts: ReadonlyMap<string, string>,
) {
  const stageKey = unwrapOptionalId(row.stageId ?? row.stage_id)
  const partnerKey = unwrapOptionalId(row.partnerId ?? row.partner_id)
  const contactKey = unwrapOptionalId(row.contactId ?? row.contact_id)
  const existingPartnerName = typeof row.partnerName === "string" && row.partnerName.trim() ? row.partnerName.trim() : undefined
  const existingContactName = typeof row.contactName === "string" && row.contactName.trim() ? row.contactName.trim() : undefined
  return {
    ...row,
    stageName: (stageKey ? stages.get(stageKey) : undefined) ?? "—",
    partnerName: (partnerKey ? contacts.get(partnerKey) : undefined) ?? existingPartnerName,
    contactName: (contactKey ? contacts.get(contactKey) : undefined) ?? existingContactName,
  }
}
