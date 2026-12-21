import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import type { CalendarCredentials, CalendarProvider } from "../../../../lib/calendar-providers"
import type { Span } from "../../../../lib/calendar-plan"

export type OAuthCalendarProvider = "google" | "microsoft"
export type ConnectionStatus = "active" | "revoked"
export type ConflictResolutionStrategy = "keep_local" | "keep_remote" | "merge"

const AUTH_METHOD_BY_PROVIDER: Record<CalendarProvider, string> = {
  google: "oauth2_pkce",
  microsoft: "oauth2_pkce",
  icloud: "caldav_app_password",
}

export interface ConnectorScope {
  organizationId: string
  companyId: string
  actor: string
}

export interface PkcePair {
  verifier: string
  challenge: string
  method: "S256"
}

export interface PendingOAuthSession {
  stateNonce: string
  scope: ConnectorScope
  provider: OAuthCalendarProvider
  redirectUri: string
  verifierEnc: string
  expiresAtMs: number
  consumedAtMs: number | null
}

export interface OAuthTokenBundle {
  provider: OAuthCalendarProvider
  accessToken: string
  refreshToken: string
  expiresAtMs: number
  scope: string
  tokenVersion: number
  calendarId: string
  tenantId?: string
  accountLabel: string
}

export interface IcloudCaldavBundle {
  provider: "icloud"
  appleId: string
  appPassword: string
  calendarUrl: string
  calendarName: string
  timeZone: string
}

export interface DiscoveredIcloudCalendar {
  calendarUrl: string
  displayName: string
  ctag?: string
}

export interface StoredConnection {
  id: string
  scope: ConnectorScope
  provider: CalendarProvider
  connectionKey: string
  status: ConnectionStatus
  accountLabel: string
  calendarId: string
  tenantId?: string
  timeZone?: string
  credentialsEnc: string | null
  syncToken: string | null
  tokenVersion: number
  connectedAt: string
  tokenRotatedAt: string | null
  revokedAt: string | null
  revokedReason: string | null
}

export interface PublicConnectionSummary {
  id: string
  provider: CalendarProvider
  connectionKey: string
  status: ConnectionStatus
  accountLabel: string
  calendarId: string
  tenantId?: string
  timeZone?: string
  tokenVersion: number
  connectedAt: string
  tokenRotatedAt: string | null
  revokedAt: string | null
}

export interface ConnectorAuditEntry {
  connectionId: string
  scope: ConnectorScope
  provider: CalendarProvider
  eventType:
    | "connected"
    | "token_rotated"
    | "revoked"
    | "reconnected"
    | "sync_blocked_revoked"
    | "conflict_detected"
    | "conflict_resolved"
  detail: string
  createdAt: string
}

export interface OAuthProviderConfig {
  provider: OAuthCalendarProvider
  clientId: string
  clientSecret?: string
  tenantId?: string
  authEndpoint?: string
  tokenEndpoint?: string
  revokeEndpoint?: string
}

const idSchema = z.string().refine(v => /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) <= 18446744073709551615n)
const actorSchema = z.string().regex(/^(?:0x)?[0-9a-f]{64}$/i).transform(v => v.toLowerCase().replace(/^0x/, ""))
const providerSchema = z.enum(["google", "microsoft", "icloud"])
const oauthProviderSchema = z.enum(["google", "microsoft"])
const timestampSchema = z.string().datetime()

export const connectorScopeSchema = z.object({
  organizationId: idSchema,
  companyId: idSchema,
  actor: actorSchema,
}).strict()

export const connectorCommandSchema = z.union([
  connectorScopeSchema.extend({ action: z.literal("status") }).strict(),
  connectorScopeSchema.extend({
    action: z.literal("oauth_start"),
    provider: oauthProviderSchema,
    redirectUri: z.string().url(),
  }).strict(),
  connectorScopeSchema.extend({
    action: z.literal("oauth_callback"),
    provider: oauthProviderSchema,
    code: z.string().min(1).max(4096),
    state: z.string().min(16).max(512),
    redirectUri: z.string().url(),
    accountLabel: z.string().max(256).optional(),
    calendarId: z.string().max(512).optional(),
  }).strict(),
  connectorScopeSchema.extend({
    action: z.literal("icloud_connect"),
    appleId: z.string().email().max(254),
    appPassword: z.string().min(8).max(128),
    calendarUrl: z.string().max(512).optional(),
    calendarName: z.string().max(120).optional(),
    timeZone: z.string().max(64).optional(),
  }).strict(),
  connectorScopeSchema.extend({
    action: z.literal("disconnect"),
    provider: providerSchema,
    reason: z.string().max(200).optional(),
  }).strict(),
  connectorScopeSchema.extend({
    action: z.literal("resolve_conflict"),
    provider: providerSchema,
    localId: idSchema,
    resolution: z.union([
      z.object({ strategy: z.literal("keep_local") }).strict(),
      z.object({ strategy: z.literal("keep_remote") }).strict(),
      z.object({ strategy: z.literal("merge"), start: timestampSchema, stop: timestampSchema }).strict(),
    ]),
  }).strict(),
])

export type ConnectorCommand = z.infer<typeof connectorCommandSchema>

export class CalendarConnectorError extends Error {
  constructor(public readonly code: "invalid" | "denied" | "conflict" | "not_found" | "unavailable") {
    super(code)
    this.name = "CalendarConnectorError"
  }
}

export function generatePkcePair(): PkcePair {
  const verifier = randomBytes(48).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge, method: "S256" }
}

export function verifyPkceVerifier(verifier: string, expectedChallenge: string): boolean {
  if (verifier.length < 43 || verifier.length > 128) return false
  const actual = Buffer.from(createHash("sha256").update(verifier).digest("base64url"))
  const expected = Buffer.from(expectedChallenge)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function generateStateNonce(): string {
  return randomBytes(32).toString("base64url")
}

export function encryptCredentialJson(key: Buffer, plaintext: string): string {
  if (key.length !== 32) throw new CalendarConnectorError("unavailable")
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, encrypted, tag]).toString("base64")
}

export function decryptCredentialJson(key: Buffer, ciphertext: string): string {
  if (key.length !== 32) throw new CalendarConnectorError("unavailable")
  const combined = Buffer.from(ciphertext.trim(), "base64")
  if (combined.length < 29) throw new CalendarConnectorError("denied")
  const iv = combined.subarray(0, 12)
  const tag = combined.subarray(combined.length - 16)
  const body = combined.subarray(12, combined.length - 16)
  const decipher = createDecipheriv("aes-256-gcm", key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8")
}

export function deriveConnectionKey(
  scope: ConnectorScope,
  connectionId: string,
  provider: CalendarProvider,
  anchor: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([scope.organizationId, scope.companyId, scope.actor, connectionId, provider, anchor]))
    .digest("hex")
}

export function validateRedirectUri(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new CalendarConnectorError("invalid")
  }
  const loopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1"
  if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback))
    || parsed.username || parsed.password || parsed.hash) {
    throw new CalendarConnectorError("invalid")
  }
  return parsed.href
}

export function validateIcloudCalendarUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new CalendarConnectorError("invalid")
  }
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash
    || !/^(?:p\d{1,3}-)?caldav\.icloud\.com$/.test(parsed.hostname)
    || !/^\/\d+\/calendars\/[a-zA-Z0-9._~-]+\/?$/.test(parsed.pathname)) {
    throw new CalendarConnectorError("invalid")
  }
  return parsed.origin + parsed.pathname.replace(/\/?$/, "/")
}

export function buildOAuthAuthorizeUrl(
  config: OAuthProviderConfig,
  redirectUri: string,
  state: string,
  pkce: PkcePair,
): string {
  const safeRedirect = validateRedirectUri(redirectUri)
  const tenant = config.tenantId || "common"
  const endpoint = config.authEndpoint ?? (
    config.provider === "google"
      ? "https://accounts.google.com/o/oauth2/v2/auth"
      : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`
  )
  const url = new URL(endpoint)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("client_id", config.clientId)
  url.searchParams.set("redirect_uri", safeRedirect)
  url.searchParams.set(
    "scope",
    config.provider === "google"
      ? "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly"
      : "offline_access Calendars.ReadWrite",
  )
  url.searchParams.set("state", state)
  url.searchParams.set("code_challenge", pkce.challenge)
  url.searchParams.set("code_challenge_method", pkce.method)
  if (config.provider === "google") {
    url.searchParams.set("access_type", "offline")
    url.searchParams.set("prompt", "consent")
  } else {
    url.searchParams.set("response_mode", "query")
    url.searchParams.set("prompt", "select_account")
  }
  return url.href
}

function rejectUnsafeXml(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new CalendarConnectorError("invalid")
}

function firstTagContent(xml: string, localName: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, "i")
  const match = re.exec(xml)
  return match ? match[1] : null
}

function decodeEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
}

function resolveIcloudHref(base: URL, href: string): URL {
  const resolved = new URL(href.trim(), base)
  if (resolved.protocol !== "https:" || resolved.port || resolved.username || resolved.password
    || !/^(?:p\d{1,3}-)?caldav\.icloud\.com$/.test(resolved.hostname)) {
    throw new CalendarConnectorError("invalid")
  }
  return resolved
}

export async function discoverIcloudCalendars(
  appleId: string,
  appPassword: string,
  transport: typeof fetch = fetch,
): Promise<DiscoveredIcloudCalendar[]> {
  if (!appleId || appleId.includes(":") || !appPassword || appPassword.length < 8) {
    throw new CalendarConnectorError("invalid")
  }
  const auth = "Basic " + Buffer.from(`${appleId}:${appPassword}`).toString("base64")
  const entry = new URL("https://caldav.icloud.com/")

  async function propfind(url: URL, depth: "0" | "1", body: string): Promise<string> {
    const resp = await transport(url.href, {
      method: "PROPFIND",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: auth, Depth: depth, "Content-Type": "application/xml; charset=utf-8" },
      body,
    })
    if (resp.status === 401 || resp.status === 403) throw new CalendarConnectorError("denied")
    if (resp.status !== 207 && !resp.ok) throw new CalendarConnectorError("unavailable")
    const xml = await resp.text()
    rejectUnsafeXml(xml)
    return xml
  }

  const principalXml = await propfind(
    entry,
    "0",
    `<D:propfind xmlns:D="DAV:"><D:prop><D:current-user-principal/></D:prop></D:propfind>`,
  )
  const principalBlock = firstTagContent(principalXml, "current-user-principal")
  const principalHref = principalBlock && firstTagContent(principalBlock, "href")
  if (!principalHref) throw new CalendarConnectorError("unavailable")
  const principalUrl = resolveIcloudHref(entry, decodeEntities(principalHref))

  const homeXml = await propfind(
    principalUrl,
    "0",
    `<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-home-set/></D:prop></D:propfind>`,
  )
  const homeBlock = firstTagContent(homeXml, "calendar-home-set")
  const homeHref = homeBlock && firstTagContent(homeBlock, "href")
  if (!homeHref) throw new CalendarConnectorError("unavailable")
  const homeUrl = resolveIcloudHref(principalUrl, decodeEntities(homeHref))

  const listXml = await propfind(
    homeUrl,
    "1",
    `<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
      <D:prop><D:resourcetype/><D:displayname/><CS:getctag/><C:supported-calendar-component-set/></D:prop>
    </D:propfind>`,
  )

  const calendars: DiscoveredIcloudCalendar[] = []
  const responseRegex = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi
  let match: RegExpExecArray | null
  while ((match = responseRegex.exec(listXml)) !== null) {
    const block = match[1]
    const href = firstTagContent(block, "href")
    const resourceType = firstTagContent(block, "resourcetype")
    if (!href || !resourceType || !/<(?:[a-zA-Z0-9_-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(resourceType)) {
      continue
    }
    const compSet = firstTagContent(block, "supported-calendar-component-set")
    if (compSet && !/name\s*=\s*["']VEVENT["']/i.test(compSet)) {
      continue
    }
    try {
      const resolved = resolveIcloudHref(homeUrl, decodeEntities(href))
      const calendarUrl = validateIcloudCalendarUrl(resolved.href)
      const displayName = decodeEntities((firstTagContent(block, "displayname") ?? "iCloud Calendar").trim())
      const ctag = firstTagContent(block, "getctag")?.trim()
      calendars.push({ calendarUrl, displayName: displayName || "iCloud Calendar", ...(ctag ? { ctag } : {}) })
    } catch {
      continue
    }
  }
  if (!calendars.length) throw new CalendarConnectorError("not_found")
  return calendars
}

function scopeEquals(a: ConnectorScope, b: ConnectorScope): boolean {
  return a.organizationId === b.organizationId && a.companyId === b.companyId && a.actor === b.actor
}

function toPublicSummary(record: StoredConnection): PublicConnectionSummary {
  return {
    id: record.id,
    provider: record.provider,
    connectionKey: record.connectionKey,
    status: record.status,
    accountLabel: record.accountLabel,
    calendarId: record.calendarId,
    ...(record.tenantId ? { tenantId: record.tenantId } : {}),
    ...(record.timeZone ? { timeZone: record.timeZone } : {}),
    tokenVersion: record.tokenVersion,
    connectedAt: record.connectedAt,
    tokenRotatedAt: record.tokenRotatedAt,
    revokedAt: record.revokedAt,
  }
}

/**
 * Self-service calendar connector store supporting Google OAuth PKCE,
 * Microsoft Graph OAuth PKCE, and Apple iCloud CalDAV, with AES-256-GCM
 * encrypted credentials, strict revocation guards, and duplicate prevention.
 */
export class CalendarConnectorStore {
  private readonly states = new Map<string, PendingOAuthSession>()
  private readonly connections: StoredConnection[] = []
  private readonly audit: ConnectorAuditEntry[] = []

  constructor(private readonly encryptionKey: Buffer) {
    if (encryptionKey.length !== 32) {
      throw new CalendarConnectorError("unavailable")
    }
  }

  listConnections(scope: ConnectorScope): PublicConnectionSummary[] {
    return this.connections
      .filter(c => scopeEquals(c.scope, scope))
      .map(toPublicSummary)
  }

  activeConnection(scope: ConnectorScope, provider?: CalendarProvider): StoredConnection | null {
    return this.connections.find(c =>
      scopeEquals(c.scope, scope)
      && (provider === undefined || c.provider === provider)
      && c.status === "active"
      && c.revokedAt === null
      && c.credentialsEnc !== null,
    ) ?? null
  }

  activeConnectionsCount(scope: ConnectorScope, provider: CalendarProvider): number {
    return this.connections.filter(c =>
      scopeEquals(c.scope, scope) && c.provider === provider && c.status === "active",
    ).length
  }

  auditHistory(scope: ConnectorScope): ConnectorAuditEntry[] {
    return this.audit.filter(entry => scopeEquals(entry.scope, scope))
  }

  startOAuth(
    scope: ConnectorScope,
    config: OAuthProviderConfig,
    redirectUri: string,
    now = new Date(),
  ): { authorizationUrl: string; state: string; expiresAt: string } {
    const safeRedirect = validateRedirectUri(redirectUri)
    const pkce = generatePkcePair()
    const stateNonce = generateStateNonce()
    const expiresAtMs = now.getTime() + 10 * 60_000
    const verifierEnc = encryptCredentialJson(this.encryptionKey, pkce.verifier)
    this.states.set(stateNonce, {
      stateNonce,
      scope,
      provider: config.provider,
      redirectUri: safeRedirect,
      verifierEnc,
      expiresAtMs,
      consumedAtMs: null,
    })
    return {
      authorizationUrl: buildOAuthAuthorizeUrl(config, safeRedirect, stateNonce, pkce),
      state: stateNonce,
      expiresAt: new Date(expiresAtMs).toISOString(),
    }
  }

  async completeOAuthCallback(
    scope: ConnectorScope,
    config: OAuthProviderConfig,
    input: { code: string; state: string; redirectUri: string; accountLabel?: string; calendarId?: string },
    transport: typeof fetch = fetch,
    now = new Date(),
  ): Promise<PublicConnectionSummary> {
    const safeRedirect = validateRedirectUri(input.redirectUri)
    const pending = this.states.get(input.state)
    if (!pending) throw new CalendarConnectorError("denied")
    if (pending.consumedAtMs !== null) throw new CalendarConnectorError("conflict")
    if (now.getTime() > pending.expiresAtMs) throw new CalendarConnectorError("invalid")
    if (!scopeEquals(pending.scope, scope) || pending.provider !== config.provider || pending.redirectUri !== safeRedirect) {
      throw new CalendarConnectorError("denied")
    }
    const verifier = decryptCredentialJson(this.encryptionKey, pending.verifierEnc)
    pending.consumedAtMs = now.getTime()

    const tenant = config.tenantId || "common"
    const tokenEndpoint = config.tokenEndpoint ?? (
      config.provider === "google"
        ? "https://oauth2.googleapis.com/token"
        : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`
    )
    const params = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      code: input.code,
      redirect_uri: safeRedirect,
      code_verifier: verifier,
    })
    if (config.clientSecret) params.set("client_secret", config.clientSecret)

    const response = await transport(tokenEndpoint, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
    })
    if (!response.ok) throw new CalendarConnectorError("denied")
    const tokenData = z.object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1),
      expires_in: z.number().optional(),
      scope: z.string().optional(),
    }).parse(await response.json())

    const bundle: OAuthTokenBundle = {
      provider: config.provider,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAtMs: now.getTime() + Math.max(60, tokenData.expires_in ?? 3600) * 1000,
      scope: tokenData.scope ?? "",
      tokenVersion: 1,
      calendarId: input.calendarId || "primary",
      ...(config.tenantId ? { tenantId: config.tenantId } : {}),
      accountLabel: input.accountLabel ?? "",
    }
    return this.storeActiveConnection(
      scope,
      config.provider,
      `${config.clientId}:${bundle.tenantId ?? ""}:${bundle.calendarId}`,
      bundle.accountLabel,
      bundle.calendarId,
      encryptCredentialJson(this.encryptionKey, JSON.stringify(bundle)),
      now,
      { tenantId: bundle.tenantId },
    )
  }

  async connectIcloud(
    scope: ConnectorScope,
    input: { appleId: string; appPassword: string; calendarUrl?: string; calendarName?: string; timeZone?: string },
    transport: typeof fetch = fetch,
    now = new Date(),
  ): Promise<PublicConnectionSummary> {
    let calendarUrl: string
    let calendarName: string
    if (input.calendarUrl) {
      calendarUrl = validateIcloudCalendarUrl(input.calendarUrl)
      calendarName = input.calendarName?.trim() || "iCloud Calendar"
    } else {
      const discovered = await discoverIcloudCalendars(input.appleId, input.appPassword, transport)
      calendarUrl = discovered[0].calendarUrl
      calendarName = discovered[0].displayName
    }
    const bundle: IcloudCaldavBundle = {
      provider: "icloud",
      appleId: input.appleId.trim(),
      appPassword: input.appPassword.trim(),
      calendarUrl,
      calendarName,
      timeZone: input.timeZone?.trim() || "UTC",
    }
    return this.storeActiveConnection(
      scope,
      "icloud",
      `${bundle.appleId}:${bundle.calendarUrl}`,
      bundle.appleId,
      bundle.calendarUrl,
      encryptCredentialJson(this.encryptionKey, JSON.stringify(bundle)),
      now,
      { timeZone: bundle.timeZone },
    )
  }

  private storeActiveConnection(
    scope: ConnectorScope,
    provider: CalendarProvider,
    anchor: string,
    accountLabel: string,
    calendarId: string,
    credentialsEnc: string,
    now: Date,
    extras: { tenantId?: string; timeZone?: string },
  ): PublicConnectionSummary {
    const hadPrior = this.connections.some(c => scopeEquals(c.scope, scope) && c.provider === provider)
    const iso = now.toISOString()
    for (const existing of this.connections) {
      if (scopeEquals(existing.scope, scope) && existing.provider === provider && existing.status === "active") {
        existing.status = "revoked"
        existing.credentialsEnc = null
        existing.syncToken = null
        existing.revokedAt = iso
        existing.revokedReason = "superseded_by_reconnect"
        this.audit.push({
          connectionId: existing.id,
          scope,
          provider,
          eventType: "revoked",
          detail: "superseded_by_reconnect",
          createdAt: iso,
        })
      }
    }
    const id = "cal_" + randomBytes(16).toString("hex")
    const connectionKey = deriveConnectionKey(scope, id, provider, anchor)
    const record: StoredConnection = {
      id,
      scope,
      provider,
      connectionKey,
      status: "active",
      accountLabel,
      calendarId,
      ...(extras.tenantId ? { tenantId: extras.tenantId } : {}),
      ...(extras.timeZone ? { timeZone: extras.timeZone } : {}),
      credentialsEnc,
      syncToken: null,
      tokenVersion: 1,
      connectedAt: iso,
      tokenRotatedAt: provider === "icloud" ? null : iso,
      revokedAt: null,
      revokedReason: null,
    }
    this.connections.push(record)
    this.audit.push({
      connectionId: id,
      scope,
      provider,
      eventType: hadPrior ? "reconnected" : "connected",
      detail: AUTH_METHOD_BY_PROVIDER[provider],
      createdAt: iso,
    })
    return toPublicSummary(record)
  }

  async disconnect(
    scope: ConnectorScope,
    provider: CalendarProvider,
    oauthConfig: OAuthProviderConfig | undefined,
    transport: typeof fetch = fetch,
    reason = "user_disconnected",
    now = new Date(),
  ): Promise<{ disconnected: true; id: string; provider: CalendarProvider; remoteRevoked: boolean; credentialsPurged: true }> {
    const active = this.activeConnection(scope, provider)
    if (!active) throw new CalendarConnectorError("not_found")
    let remoteRevoked = false
    if (provider !== "icloud" && active.credentialsEnc && oauthConfig) {
      try {
        const bundle = JSON.parse(decryptCredentialJson(this.encryptionKey, active.credentialsEnc)) as OAuthTokenBundle
        const revokeUrl = oauthConfig.revokeEndpoint ?? (
          provider === "google"
            ? "https://oauth2.googleapis.com/revoke"
            : "https://graph.microsoft.com/v1.0/me/revokeSignInSessions"
        )
        const resp = provider === "google"
          ? await transport(revokeUrl, {
              method: "POST",
              cache: "no-store",
              credentials: "omit",
              redirect: "error",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({ token: bundle.refreshToken }),
            })
          : await transport(revokeUrl, {
              method: "POST",
              cache: "no-store",
              credentials: "omit",
              redirect: "error",
              headers: { Authorization: `Bearer ${bundle.accessToken}` },
            })
        remoteRevoked = resp.ok || (provider === "google" && resp.status === 400)
      } catch {
        remoteRevoked = false
      }
    }
    const iso = now.toISOString()
    active.status = "revoked"
    active.credentialsEnc = null
    active.syncToken = null
    active.revokedAt = iso
    active.revokedReason = reason
    this.audit.push({
      connectionId: active.id,
      scope,
      provider,
      eventType: "revoked",
      detail: reason,
      createdAt: iso,
    })
    return { disconnected: true, id: active.id, provider, remoteRevoked, credentialsPurged: true }
  }

  /**
   * Resolves decrypted provider credentials ONLY if the connection is still active.
   * Any revoked connection immediately throws `denied` and records `sync_blocked_revoked`
   * so background sync workers refuse to read or write to the provider.
   */
  resolveActiveProviderCredentials(
    connectionId: string,
    oauthClientLookup: (provider: OAuthCalendarProvider) => { clientId: string; clientSecret: string },
    now = new Date(),
  ): { connectionKey: string; scope: ConnectorScope; credentials: CalendarCredentials } {
    const record = this.connections.find(c => c.id === connectionId)
    if (!record) throw new CalendarConnectorError("not_found")
    if (record.status !== "active" || record.revokedAt !== null || !record.credentialsEnc) {
      this.audit.push({
        connectionId: record.id,
        scope: record.scope,
        provider: record.provider,
        eventType: "sync_blocked_revoked",
        detail: "worker_refused_revoked_connection",
        createdAt: now.toISOString(),
      })
      throw new CalendarConnectorError("denied")
    }
    const raw = JSON.parse(decryptCredentialJson(this.encryptionKey, record.credentialsEnc)) as OAuthTokenBundle | IcloudCaldavBundle
    if (raw.provider === "icloud") {
      return {
        connectionKey: record.connectionKey,
        scope: record.scope,
        credentials: {
          provider: "icloud",
          username: raw.appleId,
          appPassword: raw.appPassword,
          calendarUrl: raw.calendarUrl,
          timeZone: raw.timeZone,
        },
      }
    }
    const client = oauthClientLookup(raw.provider)
    return {
      connectionKey: record.connectionKey,
      scope: record.scope,
      credentials: {
        provider: raw.provider,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        refreshToken: raw.refreshToken,
        calendarId: raw.calendarId,
        ...(raw.tenantId ? { tenantId: raw.tenantId } : {}),
      },
    }
  }
}

export function suggestMergedRange(local: Span | null, remote: Span | null): Span | null {
  if (local && remote) {
    const startMs = Math.min(Date.parse(local.start), Date.parse(remote.start))
    const stopMs = Math.max(Date.parse(local.stop), Date.parse(remote.stop))
    if (Number.isFinite(startMs) && Number.isFinite(stopMs) && stopMs > startMs && stopMs - startMs <= 24 * 3600_000) {
      return { start: new Date(startMs).toISOString(), stop: new Date(stopMs).toISOString() }
    }
    return local
  }
  return local ?? remote
}
