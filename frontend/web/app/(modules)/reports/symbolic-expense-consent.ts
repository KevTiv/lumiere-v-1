import { z } from "zod"
import type { ReviewScope } from "./symbolic-expense-model"

export const DAY_SECONDS = 86_400
export const MAX_GRANT_DAYS = 30
export const MAX_ENDPOINT_DAYS = 365
export const GRANT_DURATION_OPTIONS = [1, 7, 14, 30] as const
export type GrantDurationDays = (typeof GRANT_DURATION_OPTIONS)[number]

const u64String = z.string().refine(
  id => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n,
  "Expected exact positive u64 string",
)
const positiveSafeInt = z.number().int().safe().positive()
const nonNegativeSafeInt = z.number().int().safe().nonnegative()
const endpointIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/)
const referenceSchema = z.string().min(1).max(512).regex(/^(?!.*\*)[!-~]+$/)
const httpsUrlSchema = referenceSchema.refine(
  value => {
    if (!value.startsWith("https://")) return false
    const rest = value.slice(8)
    return rest.length > 0 && !rest.startsWith("/") && !/[?#@\\]/.test(rest)
  },
  "Expected HTTPS URL without query, fragment, credentials, or wildcards",
)
const actionLabelSchema = z.string().trim().min(1).max(256)

const grantSchema = z.object({
  grantId: u64String,
  endpointRevision: positiveSafeInt,
  revision: positiveSafeInt,
  expiresAtUnix: nonNegativeSafeInt,
  revoked: z.boolean(),
  active: z.boolean(),
}).strict()

const endpointSchema = z.object({
  endpointRowId: u64String,
  endpointId: endpointIdSchema,
  clientId: referenceSchema,
  issuer: httpsUrlSchema,
  audience: httpsUrlSchema,
  placementGeneration: positiveSafeInt,
  validUntilUnix: positiveSafeInt,
  zeroRetention: z.boolean(),
  enabled: z.boolean(),
  revision: positiveSafeInt,
  permittedActions: z.array(actionLabelSchema).min(1).max(32),
  deniedActions: z.array(actionLabelSchema).min(1).max(32),
  grant: grantSchema.nullable(),
}).strict()

const consentListSchema = z.object({
  organizationId: u64String,
  companyId: positiveSafeInt,
  actorIdentity: z.string().trim().min(1).max(512),
  nowUnix: positiveSafeInt,
  canConfigureEndpoints: z.boolean(),
  canManageTenantActivation: z.boolean(),
  canManagePersonalGrant: z.boolean(),
  endpoints: z.array(endpointSchema).max(50),
}).strict()

export type ConsentGrant = z.infer<typeof grantSchema>
export type ConsentEndpoint = z.infer<typeof endpointSchema>
export type ConsentState = Omit<z.infer<typeof consentListSchema>, "actorIdentity">

export type PersonalGrantStatus =
  | "not_granted"
  | "revoked"
  | "stale"
  | "expired"
  | "inactive"
  | "active"

export type ConfigureEndpointRequest = {
  companyId: number
  endpointId: string
  expectedRevision: number
  issuer: string
  audience: string
  clientId: string
  placementGeneration: number
  validUntilUnix: number
  zeroRetention: boolean
}

export type ActivationRequest = {
  companyId: number
  endpointId: string
  expectedRevision: number
  enabled: boolean
}

export type GrantMutationRequest = {
  companyId: number
  endpointId: string
  endpointRevision: number
  expectedRevision: number
  expiresAtUnix: number
  revoke: boolean
}

export type EndpointFormDraft = {
  endpointId: string
  clientId: string
  issuer: string
  audience: string
  placementGeneration: string
  validUntilDate: string
  zeroRetention: boolean
  expectedRevision: number
}

// Validate the full consent response against the active session scope and drop
// the raw actor identity before storing state in React memory.
export function readConsentState(value: unknown, scope: ReviewScope): ConsentState | null {
  if (
    !Number.isSafeInteger(scope.organizationId) || scope.organizationId <= 0 ||
    !Number.isSafeInteger(scope.companyId) || scope.companyId <= 0 ||
    !scope.actor || scope.actor === "unknown"
  ) {
    return null
  }
  const parsed = consentListSchema.safeParse(value)
  if (!parsed.success) return null
  const { actorIdentity, ...state } = parsed.data
  if (
    actorIdentity !== scope.actor ||
    state.organizationId !== String(scope.organizationId) ||
    state.companyId !== scope.companyId
  ) {
    return null
  }
  const endpointIds = new Set<string>()
  const rowIds = new Set<string>()
  for (const ep of state.endpoints) {
    if (endpointIds.has(ep.endpointId) || rowIds.has(ep.endpointRowId)) return null
    endpointIds.add(ep.endpointId)
    rowIds.add(ep.endpointRowId)
    if (ep.grant?.active) {
      if (
        ep.grant.revoked ||
        ep.grant.endpointRevision !== ep.revision ||
        ep.grant.expiresAtUnix <= state.nowUnix ||
        !ep.enabled ||
        ep.validUntilUnix <= state.nowUnix
      ) {
        return null
      }
    }
  }
  return state
}

export function isEndpointExpired(endpoint: ConsentEndpoint, nowUnix: number): boolean {
  return endpoint.validUntilUnix <= nowUnix
}

export function personalGrantStatus(endpoint: ConsentEndpoint, nowUnix: number): PersonalGrantStatus {
  const { grant } = endpoint
  if (!grant) return "not_granted"
  if (grant.revoked) return "revoked"
  if (grant.endpointRevision !== endpoint.revision) return "stale"
  if (grant.expiresAtUnix <= nowUnix) return "expired"
  if (!grant.active || !endpoint.enabled || isEndpointExpired(endpoint, nowUnix)) return "inactive"
  return "active"
}

export function computeGrantExpiryUnix(
  nowUnix: number,
  endpointValidUntilUnix: number,
  days: number,
): { expiresAtUnix: number; cappedByEndpoint: boolean } | null {
  if (
    !Number.isSafeInteger(nowUnix) || nowUnix <= 0 ||
    !Number.isSafeInteger(endpointValidUntilUnix) || endpointValidUntilUnix <= nowUnix ||
    !Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS
  ) {
    return null
  }
  const maxAllowed = Math.min(endpointValidUntilUnix, nowUnix + MAX_GRANT_DAYS * DAY_SECONDS)
  if (maxAllowed <= nowUnix) return null
  const requested = nowUnix + days * DAY_SECONDS
  const expiresAtUnix = Math.min(requested, maxAllowed)
  return {
    expiresAtUnix,
    cappedByEndpoint: requested > endpointValidUntilUnix && endpointValidUntilUnix < nowUnix + MAX_GRANT_DAYS * DAY_SECONDS,
  }
}

export function formatUnixUtc(unixSeconds: number): { iso: string; display: string } {
  const date = new Date(unixSeconds * 1000)
  const iso = date.toISOString()
  return {
    iso,
    display: `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`,
  }
}

export function utcDateInputFromUnix(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10)
}

export function emptyEndpointDraft(nowUnix: number): EndpointFormDraft {
  return {
    endpointId: "",
    clientId: "",
    issuer: "https://",
    audience: "https://",
    placementGeneration: "1",
    validUntilDate: utcDateInputFromUnix(nowUnix + 90 * DAY_SECONDS),
    zeroRetention: true,
    expectedRevision: 0,
  }
}

export function draftFromEndpoint(endpoint: ConsentEndpoint): EndpointFormDraft {
  return {
    endpointId: endpoint.endpointId,
    clientId: endpoint.clientId,
    issuer: endpoint.issuer,
    audience: endpoint.audience,
    placementGeneration: String(endpoint.placementGeneration),
    validUntilDate: utcDateInputFromUnix(endpoint.validUntilUnix),
    zeroRetention: endpoint.zeroRetention,
    expectedRevision: endpoint.revision,
  }
}

export function parseValidUntilDateUnix(dateStr: string, nowUnix: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!match || !Number.isSafeInteger(nowUnix) || nowUnix <= 0) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day, 23, 59, 59))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  const unix = Math.floor(probe.getTime() / 1000)
  if (unix <= nowUnix || unix > nowUnix + MAX_ENDPOINT_DAYS * DAY_SECONDS) return null
  return unix
}

export function buildEndpointPayload(
  companyId: number,
  draft: EndpointFormDraft,
  nowUnix: number,
): { ok: true; payload: ConfigureEndpointRequest } | { ok: false; error: string } {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return { ok: false, error: "Select a valid company." }
  }
  const endpointId = draft.endpointId.trim()
  if (!endpointIdSchema.safeParse(endpointId).success) {
    return { ok: false, error: "Endpoint ID must be 1–128 characters using letters, digits, '.', '_' or '-'." }
  }
  const clientId = draft.clientId.trim()
  if (!referenceSchema.safeParse(clientId).success) {
    return { ok: false, error: "Client ID must contain printable ASCII characters without spaces or '*'." }
  }
  const issuer = draft.issuer.trim()
  if (!httpsUrlSchema.safeParse(issuer).success) {
    return { ok: false, error: "Issuer must be an HTTPS URL without query parameters, fragments, credentials, or '*'." }
  }
  const audience = draft.audience.trim()
  if (!httpsUrlSchema.safeParse(audience).success) {
    return { ok: false, error: "Audience must be an HTTPS URL without query parameters, fragments, credentials, or '*'." }
  }
  const trimmedGeneration = draft.placementGeneration.trim()
  const placementGeneration = /^\d+$/.test(trimmedGeneration) ? Number(trimmedGeneration) : Number.NaN
  if (!Number.isSafeInteger(placementGeneration) || placementGeneration <= 0) {
    return { ok: false, error: "Placement generation must be a positive integer." }
  }
  const validUntilUnix = parseValidUntilDateUnix(draft.validUntilDate, nowUnix)
  if (validUntilUnix === null) {
    return { ok: false, error: "Validity date must be in the future and within 365 days." }
  }
  if (!Number.isSafeInteger(draft.expectedRevision) || draft.expectedRevision < 0) {
    return { ok: false, error: "Expected revision is invalid." }
  }
  return {
    ok: true,
    payload: {
      companyId,
      endpointId,
      expectedRevision: draft.expectedRevision,
      issuer,
      audience,
      clientId,
      placementGeneration,
      validUntilUnix,
      zeroRetention: draft.zeroRetention,
    },
  }
}

export function buildActivationPayload(
  companyId: number,
  endpoint: ConsentEndpoint,
  enabled: boolean,
  nowUnix: number,
): ActivationRequest | null {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) return null
  if (enabled && isEndpointExpired(endpoint, nowUnix)) return null
  return {
    companyId,
    endpointId: endpoint.endpointId,
    expectedRevision: endpoint.revision,
    enabled,
  }
}

export function buildGrantPayload(
  companyId: number,
  endpoint: ConsentEndpoint,
  days: number,
  nowUnix: number,
): GrantMutationRequest | null {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) return null
  if (!endpoint.enabled || isEndpointExpired(endpoint, nowUnix)) return null
  const expiry = computeGrantExpiryUnix(nowUnix, endpoint.validUntilUnix, days)
  if (!expiry) return null
  return {
    companyId,
    endpointId: endpoint.endpointId,
    endpointRevision: endpoint.revision,
    expectedRevision: endpoint.grant?.revision ?? 0,
    expiresAtUnix: expiry.expiresAtUnix,
    revoke: false,
  }
}

export function buildRevokePayload(
  companyId: number,
  endpoint: ConsentEndpoint,
): GrantMutationRequest | null {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) return null
  if (!endpoint.grant || endpoint.grant.revoked) return null
  return {
    companyId,
    endpointId: endpoint.endpointId,
    endpointRevision: endpoint.grant.endpointRevision,
    expectedRevision: endpoint.grant.revision,
    expiresAtUnix: endpoint.grant.expiresAtUnix,
    revoke: true,
  }
}
