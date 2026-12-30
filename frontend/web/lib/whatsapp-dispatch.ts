import { z } from "zod"

const transportSchema = z.object({
  state: z.enum([
    "not_attempted",
    "not_linked",
    "prepared",
    "attempted",
    "accepted",
    "rejected",
    "unknown",
  ]),
  providerAccepted: z.boolean(),
})

const templateSchema = z.object({
  id: z.string(),
  name: z.string(),
  language: z.string(),
  body: z.string(),
  parameterCount: z.number().int().min(0).max(20),
})

export const whatsappOptionsSchema = z.object({
  messageId: z.string(),
  body: z.string(),
  senderName: z.string(),
  recipient: z.string(),
  replyWindowOpen: z.boolean(),
  optedOut: z.boolean(),
  quietHoursAllow: z.boolean(),
  templates: z.array(templateSchema),
  transport: transportSchema,
  dailyLimit: z.number().int(),
})

export const whatsappReviewSchema = z.object({
  reviewId: z.string().regex(/^[a-f0-9]{64}$/),
  messageId: z.string(),
  senderName: z.string(),
  recipient: z.string(),
  body: z.string(),
  expiresInSeconds: z.number().int().positive().max(600),
})

export const whatsappStatusSchema = z.object({
  messageId: z.string(),
  deliveryState: z.string(),
  transport: transportSchema,
})

export const whatsappSendSchema = z.object({
  state: z.enum(["accepted", "rejected", "already_attempted", "unknown"]),
  messageId: z.string(),
  canAutomaticallyRetry: z.literal(false),
})

const gapsSchema = z.array(z.object({ code: z.string(), message: z.string() }))

const whatsappConnectionSchema = z.object({
  accountId: z.string(),
  connected: z.boolean(),
  missing: gapsSchema,
  sendingReady: z.boolean(),
  sendingMissing: gapsSchema,
})

/** Links this server to the sender. Throws with everything still to be fixed. */
export async function connectWhatsApp(accountId: string, companyId: string): Promise<string> {
  const result = await whatsappRequest(
    `/api/whatsapp/accounts/${encodeURIComponent(accountId)}/connect`,
    whatsappConnectionSchema,
    { method: "POST", body: JSON.stringify({ companyId }) },
  )
  const list = (gaps: z.infer<typeof gapsSchema>) => gaps.map((gap) => gap.message).join(" ")
  if (!result.connected) throw new Error(`Not connected yet. ${list(result.missing)}`)
  return result.sendingReady
    ? "WhatsApp is connected. It can receive and send messages."
    : `WhatsApp is connected and can receive messages. Before sending: ${list(result.sendingMissing)}`
}

export type WhatsAppChoice =
  | { mode: "reply" }
  | { mode: "template"; templateId: string; parameters: string[] }
export type WhatsAppOptions = z.infer<typeof whatsappOptionsSchema>
export type WhatsAppReview = z.infer<typeof whatsappReviewSchema>
export type WhatsAppStatus = z.infer<typeof whatsappStatusSchema>

export async function whatsappRequest<T>(
  url: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...init.headers },
  })
  const payload: unknown = await response.json()
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(payload)
    throw new Error(error.success ? error.data.error : "WhatsApp request could not be confirmed")
  }
  return schema.parse(payload)
}

/** Parameters are inserted once and are never interpreted as placeholders. */
export function renderWhatsAppTemplate(body: string, parameters: readonly string[]): string | null {
  let invalid = false
  const rendered = body.replace(/\{\{([^}]*)\}\}/g, (_match: string, index: string) => {
    if (!/^[1-9][0-9]*$/.test(index)) {
      invalid = true
      return ""
    }
    const value = parameters[Number(index) - 1]
    if (value === undefined) {
      invalid = true
      return ""
    }
    return value
  })
  return invalid || !rendered.trim() || new TextEncoder().encode(rendered).length > 4000
    ? null
    : rendered
}

/** Only a fixed message or the exact authenticated link can fill a reminder template. */
export function reminderTemplateParameters(
  template: Pick<WhatsAppOptions["templates"][number], "body" | "parameterCount">,
  message: string,
): string[] | null {
  if (template.parameterCount === 0) return template.body === message ? [] : null
  const link = message.match(/https:\/\/\S+$/)?.[0]
  if (!link || template.parameterCount !== 1) return null
  return renderWhatsAppTemplate(template.body, [link]) === message ? [link] : null
}

export function canReviewWhatsApp(options: WhatsAppOptions): boolean {
  return (
    options.transport.state === "not_attempted" &&
    !options.transport.providerAccepted &&
    !options.optedOut &&
    options.quietHoursAllow
  )
}

export function matchesWhatsAppReview(options: WhatsAppOptions, review: WhatsAppReview): boolean {
  return (
    review.messageId === options.messageId &&
    review.senderName === options.senderName &&
    review.recipient === options.recipient &&
    review.body === options.body
  )
}
