import { z } from "zod"

const id = z.string().regex(/^[1-9]\d{0,19}$/)
const identity = z.string().regex(/^[a-f0-9]{64}$/)
const chat = z.object({
  id, kind: z.enum(["group", "direct"]), title: z.string().max(100),
  members: z.array(identity).min(1).max(100), creator: identity, revision: id,
})
const message = z.object({
  id, chatId: id, author: identity, body: z.string().min(1), sentAt: z.string().datetime(),
  replyTo: id.nullable(), replyPreview: z.string().nullable(),
})
const view = z.object({
  organizationId: id, companyId: id, actorId: identity, canCreate: z.boolean(),
  people: z.record(identity, z.string()), chats: z.array(chat),
  messages: z.array(message).max(50), hasOlder: z.boolean(),
})
const receipt = z.object({ chatId: id, messageId: id.nullable() })

export type TeamView = z.infer<typeof view>
export type TeamChat = z.infer<typeof chat>
export type TeamScope = { organizationId: string; companyId: string; actorId: string }
export type TeamCommand =
  | { action: "create"; kind: TeamChat["kind"]; members: string[]; title: string; requestKey: string }
  | { action: "members"; chatId: string; revision: string; members: string[] }
  | { action: "send"; chatId: string; revision: string; body: string; replyTo: string | null; requestKey: string }

export function teamUrl(scope: TeamScope, chatId?: string, before?: string) {
  const params = new URLSearchParams({ organizationId: scope.organizationId, companyId: scope.companyId })
  if (chatId) params.set("chatId", chatId)
  if (chatId && before) params.set("before", before)
  return "/api/messaging/team/chats?" + params
}

// Reject stale, cross-company and malformed responses before they can seed a view.
export function teamView(raw: unknown, scope: TeamScope, selected?: string) {
  const result = view.safeParse(raw)
  if (!result.success) throw new Error("team_response")
  const data = result.data
  if (data.organizationId !== scope.organizationId || data.companyId !== scope.companyId ||
      data.actorId !== scope.actorId || !Object.hasOwn(data.people, scope.actorId)) {
    throw new Error("team_scope")
  }
  const chats = new Set(data.chats.map(item => item.id))
  if (chats.size !== data.chats.length || data.chats.some(item =>
    !item.members.includes(scope.actorId) || !item.members.includes(item.creator) ||
    new Set(item.members).size !== item.members.length ||
    (item.kind === "direct" ? item.members.length !== 2 || item.title !== "" : !item.title.trim()))) {
    throw new Error("team_membership")
  }
  if (data.messages.some(item => item.chatId !== selected || !chats.has(item.chatId))) {
    throw new Error("team_history")
  }
  return data
}

export function teamReceipt(raw: unknown, action: TeamCommand) {
  const result = receipt.safeParse(raw)
  if (!result.success || (action.action !== "create" && result.data.chatId !== action.chatId) ||
      (action.action === "send") !== Boolean(result.data.messageId)) throw new Error("team_outcome")
  return result.data
}

export function participantName(data: TeamView, id: string, fallback: string) {
  const name = data.people[id]?.trim()
  if (!name) return fallback + " · " + id.slice(-8)
  const duplicates = Object.values(data.people).filter(value => value.trim() === name)
  return duplicates.length > 1 ? name + " · " + id.slice(-8) : name
}
