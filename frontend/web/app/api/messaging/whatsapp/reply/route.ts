import "server-only"
import { FacebookAdsApi } from "facebook-nodejs-business-sdk"
import { z } from "zod"
import { resolveRequestCredentials } from "@/lib/auth-credentials"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { sameOriginWorkRequest, readWorkCommand } from "@/lib/work-bridge-request"
import { validId } from "@/lib/meta-whatsapp"

export const runtime = "nodejs"

const id = z.string().refine(validId)
const scope = z.object({ organizationId: id, companyId: id })
const effect = z.string().regex(/^[0-9a-f]{64}$/)
const prepare = scope.extend({
  action: z.enum(["preview", "send"]),
  effect: effect.optional(),
})
const body = z.string().trim().min(1).max(4000)
const input = z.union([
  scope.extend({ action: z.literal("status"), effect }).strict(),
  scope.extend({ action: z.literal("history"), messageId: id }).strict(),
  scope.extend({ action: z.literal("history"), accountId: id, groupId: z.string().min(1).max(512), sourceMessageId: z.string().min(1).max(255) }).strict(),
  prepare.extend({ messageId: id, body }).strict(),
  prepare.extend({ accountId: id, groupId: z.string().min(1).max(512), sourceMessageId: z.string().min(1).max(255), body }).strict(),
  prepare.extend({ accountId: id, subject: z.string().trim().min(1).max(100) }).strict(),
])
const outcome = z.object({ effect, status: z.enum(["missing", "uncertain", "failed", "accepted", "sent", "delivered"]) })
const phone = z.string().regex(/^[1-9]\d{0,31}$/)
const preview = outcome.extend({ label: z.string().min(1), phoneNumberId: phone, kind: z.enum(["individual", "group", "create_group"]) })
const claim = preview.omit({ label: true }).extend({
  status: z.literal("claimed"), to: z.string().min(1).max(512), body, source: z.string().max(255),
})
const providerId = z.string().min(1).max(512).regex(/^\S+$/)
// Group creation can return an asynchronous request_id before a group ID
// exists. The administrator must still refresh the number's list for a grant.
const groupResult = z.union([
  z.object({ request_id: providerId }).transform(row => ({ id: row.request_id, invite_link: undefined })),
  z.object({ id: providerId, invite_link: z.string().optional() }),
])
const messageResult = z.object({ messages: z.array(z.object({ id: providerId })).length(1) })

function json(value: object, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } })
}

async function dispatch(token: string, order: z.infer<typeof claim>) {
  const api = new FacebookAdsApi(token, "en_US", false)
  const create = order.kind === "create_group"
  const payload = create
    ? { messaging_product: "whatsapp", subject: order.body, join_approval_mode: "approval_required" }
    : { messaging_product: "whatsapp", recipient_type: order.kind, to: order.to, context: { message_id: order.source },
        type: "text", text: { body: order.body, preview_url: false } }
  let timer: ReturnType<typeof setTimeout> | undefined
  // Once a claim exists, any ambiguous result stays uncertain. The SDK has no
  // cancellation API, so a late provider response must never trigger a retry.
  const result = await Promise.race([
    api.call("POST", [order.phoneNumberId, create ? "groups" : "messages"], payload),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), 12000)
    }),
  ]).finally(() => clearTimeout(timer))
  if (create) {
    const group = groupResult.parse(result)
    const link = group.invite_link
    return { providerId: group.id, invite: link && /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+$/.test(link) ? link : undefined }
  }
  return { providerId: messageResult.parse(result).messages[0]!.id, invite: undefined }
}

class AccessError extends Error {
  constructor(public status: number) { super() }
}

export async function POST(request: Request) {
  if (!sameOriginWorkRequest(request)) return json({ error: "denied" }, 403)
  const parsed = input.safeParse(await readWorkCommand(request, 16384))
  if (!parsed.success) return json({ error: "invalid" }, 400)
  const req = parsed.data
  const base = resolveApiServerBaseUrl()
  const secret = process.env.LUMIERE_WORK_BRIDGE_SECRET
  if (!base || !secret || secret.length < 32 || secret.trim() !== secret ||
    (req.action !== "status" && req.action !== "history" && process.env.LUMIERE_WHATSAPP_SEND_ENABLED !== "true"))
    return json({ error: "disabled" }, 503)
  const { authorization } = await resolveRequestCredentials(request)
  if (!authorization) return json({ error: "denied" }, 401)
  const bridge = async (command: object): Promise<unknown> => {
    const res = await fetch(base + "/v1/messaging/whatsapp/outbound", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
      headers: { Authorization: authorization, "Content-Type": "application/json", "x-lumiere-work-bridge": secret },
      body: JSON.stringify(command),
    })
    if (!res.ok) throw new AccessError(res.status)
    return res.json()
  }
  let claiming = false
  try {
    if (req.action === "history") {
      const row = z.object({ body, status: outcome.shape.status, time: z.number().int().positive() })
      return json(z.object({ replies: z.array(row).max(50) }).parse(await bridge(req)))
    }
    if (req.action === "status") return json(outcome.parse(await bridge(req)))
    const checked = preview.parse(await bridge({ ...req, action: "preview" }))
    const token = process.env["LUMIERE_WHATSAPP_META_TOKEN_" + checked.phoneNumberId]?.trim()
    if (!token) return json({ error: "disabled" }, 503)
    if (req.action === "preview") return json(checked)
    if (req.effect !== checked.effect) return json({ error: "changed" }, 409)
    if (checked.status !== "missing") return json(outcome.parse(checked))
    claiming = true
    const response = await bridge({ ...req, action: "claim" })
    const prior = outcome.safeParse(response)
    if (prior.success) return json(prior.data)
    const order = claim.parse(response)
    if (order.phoneNumberId !== checked.phoneNumberId || order.kind !== checked.kind || order.effect !== checked.effect ||
        order.body !== ("body" in req ? req.body : req.subject)) throw new Error("Claim mismatch")
    const settle = { organizationId: req.organizationId, companyId: req.companyId, effect: checked.effect, action: "settle" }
    let delivered
    try {
      delivered = await dispatch(token, order)
    } catch (e) {
      // Only a definitive provider rejection is a failure. Never log the SDK
      // exception since Graph errors can embed access tokens and content.
      const rejection = z.object({ status: z.number(), response: z.object({ code: z.number() }) }).safeParse(e)
      if (!rejection.success || ![400, 401, 403, 404, 422].includes(rejection.data.status)) throw new Error("Uncertain")
      return json(outcome.parse(await bridge({ ...settle, failed: true })))
    }
    const saved = outcome.parse(await bridge({ ...settle, providerId: delivered.providerId }))
    return json({ ...saved, invite: delivered.invite })
  } catch (error) {
    if (claiming && req.action === "send") return json({ effect: req.effect, status: "uncertain" }, 202)
    if (error instanceof AccessError && [400, 401, 403, 409].includes(error.status))
      return json({ error: error.status === 409 ? "changed" : "denied" }, error.status)
    return json({ error: "unavailable" }, 503)
  }
}
