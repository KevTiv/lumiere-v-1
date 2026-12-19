import { z } from "zod"
import type { GroupPage, MetaScope } from "@/lib/meta-whatsapp"

const identifier = z.string().regex(/^[1-9][0-9]{0,19}$/)
const historyId = z.string().refine(value =>
  /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n)
const groupGrant = z.object({
  id: z.string().min(1),
  subject: z.string().min(1),
  grantId: historyId,
  enabledAt: z.number().int().positive(),
  allowReplies: z.boolean(),
})

export const accessSchema = z.object({
  groups: z.array(groupGrant),
  canManage: z.boolean(),
  canSend: z.boolean(),
})

export const historySchema = z.object({
  messages: z.array(z.object({
    id: historyId,
    providerMessageId: z.string().min(1),
    contactId: identifier,
    body: z.string().min(1),
    sentAt: z.number().int().positive(),
  })).max(50),
  before: historyId.nullable(),
})

export type Grant = z.infer<typeof groupGrant>
export type HistoryMessage = z.infer<typeof historySchema>["messages"][number]
export type Scope = MetaScope & { accountId: string }
export type Discovery = GroupPage["groups"][number] & { expiresAt?: number; proof?: string }
export type Action = "enable" | "disable" | "allowReplies" | "stopReplies"

export function accessUrl(scope: Scope, grantId?: string, before?: string) {
  const params = new URLSearchParams(scope)
  if (grantId) params.set("grantId", grantId)
  if (before) params.set("before", before)
  return "/api/messaging/whatsapp/group-access?" + params
}

export function changeRequest(action: Action, group: Discovery | Grant, discovery?: Discovery) {
  const request = { groupId: group.id, action }
  if (action === "disable" || action === "stopReplies") return request
  if (group.id !== discovery?.id || !discovery.proof || !discovery.expiresAt) throw new Error("refresh")
  const { subject, proof, expiresAt } = discovery
  return { ...request, subject, proof, expiresAt }
}

export function withinWindow(grant: Grant, sentAt: number, now: number) {
  return grant.allowReplies && sentAt >= grant.enabledAt && sentAt <= now && now - sentAt < 86370
}
