import "server-only"
import { createHash, createHmac } from "node:crypto"
import { FacebookAdsApi } from "facebook-nodejs-business-sdk"
import { z } from "zod"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { resolveRequestCredentials } from "@/lib/auth-credentials"
import { validId } from "@/lib/meta-whatsapp"
import { readWorkCommand, sameOriginWorkRequest } from "@/lib/work-bridge-request"

export const runtime = "nodejs"

const id = z.string().refine(validId)
const scope = z.object({
  organizationId: id, companyId: id, accountId: id, grantId: id,
  // This identifier is a single Graph path component. Never pass a URL or
  // accept an arbitrary group from the caller without the active ERP grant.
  groupId: z.string().regex(/^[A-Za-z0-9_+=@-]{1,512}$/),
})
const command = z.union([
  scope.extend({ action: z.enum(["invite", "requests"]) }).strict(),
  scope.extend({ action: z.literal("approve"), proof: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
])
const access = z.object({ phoneNumberId: z.string().regex(/^[1-9]\d{0,31}$/), claimed: z.boolean() })
const invite = z.object({ invite_link: z.string().regex(/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+$/) })
const providerId = z.string().regex(/^[^\s\x00-\x1f]{1,512}$/)
const pending = z.object({
  data: z.array(z.object({
    join_request_id: providerId,
    wa_id: z.string().regex(/^[1-9]\d{6,14}$/).nullish(),
    user_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,256}$/).nullish(),
  })).max(100),
  paging: z.object({ next: z.string().optional() }).optional(),
})

function json(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } })
}

async function timed(operation: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), 10000)
    }),
  ]).finally(() => clearTimeout(timer))
}

export async function POST(request: Request) {
  if (!sameOriginWorkRequest(request)) return json({ error: "denied" }, 403)
  const input = command.safeParse(await readWorkCommand(request, 4096))
  if (!input.success) return json({ error: "invalid" }, 400)
  const { organizationId, companyId, accountId, grantId, groupId } = input.data
  const { authorization } = await resolveRequestCredentials(request)
  if (!authorization) return json({ error: "denied" }, 401)
  const base = resolveApiServerBaseUrl()
  const secret = process.env.LUMIERE_WORK_BRIDGE_SECRET
  if (!base || !secret || secret.length < 32 || process.env.LUMIERE_WHATSAPP_SEND_ENABLED !== "true")
    return json({ error: "disabled" }, 503)
  const query = new URLSearchParams({ organizationId, companyId, accountId, grantId })
  async function verify(requestHash?: string) {
    const response = await fetch(base + "/v1/messaging/whatsapp/group-access?" + query, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
      headers: { Authorization: authorization!, "Content-Type": "application/json", "x-lumiere-work-bridge": secret! },
      body: JSON.stringify({ groupId, requestHash }),
    })
    if (!response.ok) throw new Error("Group access unavailable")
    return access.parse(await response.json())
  }

  let attempted = false
  try {
    const { phoneNumberId } = await verify()
    const token = process.env["LUMIERE_WHATSAPP_META_TOKEN_" + phoneNumberId]?.trim()
    if (!token) return json({ error: "disabled" }, 503)
    const api = new FacebookAdsApi(token, "en_US", false)
    const data = input.data
    if (data.action === "invite") {
      const result = invite.parse(await timed(api.call("GET", [groupId, "invite_link"], {})))
      if ((await verify()).phoneNumberId !== phoneNumberId) return json({ error: "denied" }, 403)
      return json({ invite: result.invite_link })
    }

    // Re-fetch on approval. The browser only sees a proof bound to this grant
    // and applicant, and can never supply an arbitrary Meta request ID.
    const page = pending.parse(await timed(api.call("GET", [groupId, "join_requests"], { limit: 50 })))
    const rows = page.data.map(row => {
      const label = row.user_id ?? (row.wa_id && "•••" + row.wa_id.slice(-4))
      if (!label) throw new Error("Unknown participant")
      const proof = createHmac("sha256", secret).update(JSON.stringify([
        "meta-join-v1", organizationId, companyId, accountId, phoneNumberId, grantId, groupId,
        row.join_request_id, row.user_id, row.wa_id,
      ])).digest("hex")
      return { proof, label, requestId: row.join_request_id }
    })
    if (data.action === "approve") {
      const matches = rows.filter(row => row.proof === data.proof)
      const selected = matches[0]
      if (!selected || matches.length !== 1 || rows.filter(r => r.label === selected.label).length !== 1)
        return json({ error: "changed" }, 409)
      const digest = createHash("sha256").update(JSON.stringify([phoneNumberId, groupId, selected.requestId])).digest("hex")
      const approval = await verify(digest)
      if (approval.phoneNumberId !== phoneNumberId) return json({ error: "changed" }, 409)
      if (!approval.claimed) return json({ status: "uncertain" }, 202)
      attempted = true
      const result = await timed(api.call("POST", [groupId, "join_requests"], {
        messaging_product: "whatsapp", join_requests: [selected.requestId],
      }))
      z.object({ request_id: providerId }).parse(result)
      return json({ status: "accepted" }, 202)
    }
    if ((await verify()).phoneNumberId !== phoneNumberId) return json({ error: "denied" }, 403)
    return json({ requests: rows.map(({ proof, label }) => ({ proof, label })), more: !!page.paging?.next })
  } catch {
    // The SDK exception can include a URL, token or participant identifiers.
    return attempted ? json({ status: "uncertain" }, 202) : json({ error: "unavailable" }, 503)
  }
}
