import { z } from "zod"

/** The API reads the same flag, so both processes accept `1` and `true`. */
export function whatsappSendEnabled(value = process.env.LUMIERE_WHATSAPP_SEND_ENABLED) {
  return value === "1" || value === "true"
}

/** All Meta identifiers stay strings. In particular, never round-trip them through Number. */
const accountSchema = z.object({
  accountId: z.string().refine(validId),
  businessAccountId: z.string().refine(providerId),
  phoneNumberId: z.string().refine(providerId),
})
const accountsSchema = z.object({
  organizationId: z.string().refine(validId),
  companyId: z.string().refine(validId),
  accounts: z.array(accountSchema),
})
const pagingSchema = z.object({
  next: z.string().optional(),
  cursors: z.object({ after: z.string().optional() }).optional(),
}).optional()
const label = z.string().max(512).refine(value => value.trim().length > 0)
const groupsSchema = z.array(z.object({ id: label, subject: label })).max(100)
const groupPageSchema = z.object({
  data: z.union([groupsSchema, z.object({ groups: groupsSchema })]),
  paging: pagingSchema,
})
const numberPageSchema = z.object({
  data: z.array(z.object({
    id: z.string().refine(providerId),
    display_phone_number: z.string().optional(),
    code_verification_status: z.string().optional(),
  })).max(100),
  paging: pagingSchema,
})
const failureSchema = z.object({
  response: z.object({ code: z.number().optional() }).nullish(),
  status: z.number().optional(),
})

export type MetaAccount = z.infer<typeof accountSchema>
export type MetaScope = Pick<z.infer<typeof accountsSchema>, "organizationId" | "companyId">
export type GroupPage = { groups: z.infer<typeof groupsSchema>; after: string | null }

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n
}

function providerId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,31}$/.test(value)
}

export function authorizedAccounts(payload: unknown, scope: MetaScope): MetaAccount[] {
  const value = accountsSchema.parse(payload)
  if (value.organizationId !== scope.organizationId || value.companyId !== scope.companyId)
    throw new Error("Invalid account scope")
  const phones = new Set<string>()
  const ids = new Set<string>()
  for (const { accountId, phoneNumberId } of value.accounts) {
    if (ids.has(accountId) || phones.has(phoneNumberId)) throw new Error("Invalid WhatsApp binding")
    ids.add(accountId)
    phones.add(phoneNumberId)
  }
  return value.accounts
}

export function validCursor(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_+=/.-]{1,2048}$/.test(value)
}

/** A paging URL can contain the access token. Return only the opaque after cursor. */
export function groupPage(payload: unknown): GroupPage {
  const { data, paging } = groupPageSchema.parse(payload)
  const after = paging?.next ? paging.cursors?.after : null
  if (after !== null && !validCursor(after)) throw new Error("Invalid group cursor")
  return { groups: Array.isArray(data) ? data : data.groups, after }
}

interface GraphReader {
  call(method: "GET", path: string[], params: Record<string, string | number>): Promise<unknown>
}

export async function activeGroups(api: GraphReader, phoneNumberId: string, after?: string) {
  if (!providerId(phoneNumberId) || (after !== undefined && !validCursor(after)))
    throw new Error("Invalid group request")
  const data = await api.call("GET", [phoneNumberId, "groups"], {
    limit: 50, ...(after ? { after } : {}),
  })
  return groupPage(data)
}

export function metaFailure(error: unknown) {
  // SDK exceptions may carry a token in the URL or body. Never log or return the original.
  const result = failureSchema.safeParse(error)
  const exception = result.success ? result.data : undefined
  const code = exception?.response?.code
  if (code === 131215) return "ineligible"
  if (code === 190) return "credentials"
  if (code === 10 || code === 200 || exception?.status === 403) return "permissions"
  if (code === 131208 || code === 4 || exception?.status === 429) return "rate_limited"
  return "unavailable"
}

// Resolve the destination from the bound WABA at copy time. Never use a typed
// phone number, a browser-provided Graph path or the first result as a fallback.
export async function verifiedReportNumber(api: GraphReader, account: MetaAccount) {
  if (!providerId(account.businessAccountId) || !providerId(account.phoneNumberId))
    throw new Error("Invalid account")
  let after: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < 5; page++) {
    const response = numberPageSchema.parse(await api.call("GET", [account.businessAccountId, "phone_numbers"], {
      fields: "id,display_phone_number,code_verification_status", limit: 100, ...(after ? { after } : {}),
    }))
    const matches = response.data.filter(row => row.id === account.phoneNumberId)
    if (matches.length > 1) break
    if (matches.length === 1) {
      const row = matches[0]
      const display = row?.display_phone_number
      if (row?.code_verification_status !== "VERIFIED" || typeof display !== "string" ||
        !/^\+?[0-9 ()-]{7,32}$/.test(display)) break
      const digits = display.replace(/\D/g, "")
      if (!/^[1-9]\d{6,14}$/.test(digits)) break
      return { digits }
    }
    const paging = response.paging
    const cursor = paging?.cursors?.after
    if (!paging?.next || !validCursor(cursor) || seen.has(cursor)) break
    after = cursor
    seen.add(cursor)
  }
  throw new Error("Unable to confirm a verified phone on the business account")
}

export const reportTemplate = "Store [name], till [ID], [YYYY-MM-DD], counted cash [currency] [amount]"

export function reportLink(digits: unknown) {
  if (typeof digits !== "string" || !/^[1-9]\d{6,14}$/.test(digits)) throw new Error("Invalid phone")
  return "https://wa.me/" + digits + "?text=" + encodeURIComponent(reportTemplate)
}
