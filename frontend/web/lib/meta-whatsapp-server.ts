import "server-only"
import { createHmac } from "node:crypto"
import { FacebookAdsApi } from "facebook-nodejs-business-sdk"
import { resolveRequestCredentials } from "@/lib/auth-credentials"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { activeGroups, verifiedReportNumber, authorizedAccounts, metaFailure, validCursor, validId } from "@/lib/meta-whatsapp"

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } })
}

export async function readMeta(request: Request, operation: "groups" | "report-number") {
  const params = new URL(request.url).searchParams
  const organizationId = params.get("organizationId")
  const companyId = params.get("companyId")
  const accountId = params.get("accountId")
  const after = params.get("after") ?? undefined
  if (!validId(organizationId) || !validId(companyId) || !validId(accountId) ||
    (after !== undefined && !validCursor(after))) return json({ error: "invalid_request" }, 400)
  const base = resolveApiServerBaseUrl()
  if (!base) return json({ error: "unavailable" }, 503)

  try {
    const { authorization } = await resolveRequestCredentials(request)
    if (!authorization) return json({ error: "denied" }, 401)
    const scope = { organizationId, companyId }
    // Rust resolves the session, tenant placement, company membership and active binding.
    // The browser cannot supply a provider number or choose the credential name.
    const authorize = async () => {
      const result = await fetch(base + "/v1/messaging/whatsapp/accounts?" + new URLSearchParams(scope), {
        headers: { Authorization: authorization }, cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(8000),
      })
      if (result.status === 401 || result.status === 403) return undefined
      if (!result.ok) throw new Error("Account discovery failed")
      return authorizedAccounts(await result.json(), scope).find(a => a.accountId === accountId)
    }
    const account = await authorize()
    if (!account) return json({ error: "denied" }, 403)
    const token = process.env["LUMIERE_WHATSAPP_META_TOKEN_" + account.phoneNumberId]?.trim()
    if (!token) return json({ error: "unconfigured" }, 503)

    // init() changes the process-wide default client. Isolate credentials per request.
    const api = new FacebookAdsApi(token, "en_US", false)
    let timeout: ReturnType<typeof setTimeout> | undefined
    const page = await Promise.race([
      operation === "groups" ? activeGroups(api, account.phoneNumberId, after) : verifiedReportNumber(api, account),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timed out")), 10000)
      }),
    ]).finally(() => clearTimeout(timeout))
    const current = await authorize()
    if (current?.phoneNumberId !== account.phoneNumberId || current.businessAccountId !== account.businessAccountId)
      return json({ error: "denied" }, 403)
    const secret = process.env.LUMIERE_WORK_BRIDGE_SECRET
    if ("groups" in page && secret && secret.length >= 32 && secret.trim() === secret) {
      // Only groups returned for the authorized number may be enabled in the ERP.
      const expiresAt = Math.floor(Date.now() / 1000) + 300
      const groups = page.groups.map(group => {
        const payload = JSON.stringify(["meta-group-v1", organizationId, companyId, accountId,
          account.businessAccountId, account.phoneNumberId, group.id, group.subject, String(expiresAt)])
        const proof = createHmac("sha256", secret).update(payload).digest("hex")
        return { ...group, expiresAt, proof }
      })
      return json({ groups, after: page.after })
    }
    return json(page)
  } catch (error) {
    return json({ error: metaFailure(error) }, 502)
  }
}
