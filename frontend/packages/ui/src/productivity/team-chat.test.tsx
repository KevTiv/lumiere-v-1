import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { TeamChatDialog } from "../../../../web/app/(modules)/messages/team-chat-dialog"
import type { TeamCommand } from "../../../../web/app/(modules)/messages/team-chat"

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-fetch", () => ({ apiFetch }))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string; name?: string }) =>
      opts?.defaultValue?.replace("{{name}}", opts.name ?? "") ?? key,
  }),
}))

const actorId = "a".repeat(64), peer = "b".repeat(64), manager = "c".repeat(64)
const scope = { organizationId: "7", companyId: "8", actorId }
const chat = { id: "9007199254740993", kind: "group", title: "Store managers", members: [actorId, peer], creator: actorId, revision: "1" }
const message = { id: "17", chatId: chat.id, author: peer, body: "counted RWF 485,000", replyTo: null, replyPreview: null, sentAt: "2026-03-10T12:23:34.120Z" }
const people = { [actorId]: "Ada", [peer]: "Ben", [manager]: "Cam" }
const button = (name: string) => screen.getByRole("button", { name })
const click = (name: string) => fireEvent.click(button(name))

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  cleanup()
  apiFetch.mockReset()
  vi.unstubAllGlobals()
})

async function setup() {
  const commands: TeamCommand[] = []
  const state = { allowed: true, member: true, canCreate: true, loseResponse: false }
  apiFetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (!state.allowed) return Response.json({}, { status: 403 })
    const selected = url.includes("chatId=" + chat.id)
    if (init.method === "POST") {
      const command: TeamCommand = JSON.parse(String(init.body))
      commands.push(command)
      if (state.loseResponse) {
        state.loseResponse = false
        throw new Error("Lost response")
      }
      return Response.json({ chatId: chat.id, messageId: command.action === "send" ? "18" : null })
    }
    return Response.json({ ...scope, people, canCreate: state.canCreate, chats: state.member ? [chat] : [],
      messages: selected && state.member ? [message] : [], hasOlder: false })
  })
  const client = new QueryClient()
  render(<QueryClientProvider client={client}><TeamChatDialog {...scope} scopeKey="active-user" canCreate /></QueryClientProvider>)
  expect(apiFetch).not.toHaveBeenCalled()
  click("Team chat")
  await screen.findByText("Store managers")
  return { client, commands, state }
}

it("starts a direct message using a single company colleague", async () => {
  const { commands } = await setup()
  click("Direct message")
  fireEvent.click(screen.getByRole("combobox", { name: "Colleague" }))
  fireEvent.click(await screen.findByRole("option", { name: "Ben" }))
  click("Open chat")
  await waitFor(() => expect(commands).toHaveLength(1))
  expect(commands[0]).toMatchObject({ action: "create", kind: "direct", members: [peer], title: "" })
})

it("creates a named group and lets its creator replace members with the shared multi-picker", async () => {
  const { commands } = await setup()
  click("New group")
  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Store managers" } })
  expect(button("Create group").hasAttribute("disabled")).toBe(true)
  fireEvent.click(screen.getByRole("combobox", { name: "Group members" }))
  fireEvent.click(await screen.findByRole("option", { name: "Ben" }))
  click("Create group")
  await screen.findByText(message.body)
  expect(commands[0]).toMatchObject({ action: "create", kind: "group", members: [peer], title: chat.title })
  click("Manage members")
  click("Remove Ben")
  fireEvent.click(screen.getByRole("combobox", { name: "Group members" }))
  fireEvent.click(await screen.findByRole("option", { name: "Cam" }))
  click("Save members")
  await waitFor(() => expect(commands[1]).toEqual({ action: "members", chatId: chat.id, revision: "1", members: [manager] }))
})

it("retries an unconfirmed reply with the same key and hides all history on removal", async () => {
  const { client, commands, state } = await setup()
  click(chat.title)
  await screen.findByText(message.body)
  click("Reply")
  const input = screen.getByLabelText("Message to this chat")
  fireEvent.change(input, { target: { value: "Confirm tomorrow" } })
  state.loseResponse = true
  click("Send to chat")
  fireEvent.click(await screen.findByRole("button", { name: "Retry request" }))
  await waitFor(() => expect(commands).toHaveLength(2))
  expect(commands[0]).toEqual(commands[1])
  expect(commands[0]).toMatchObject({
    action: "send", replyTo: "17", body: "Confirm tomorrow", requestKey: expect.any(String), revision: "1", chatId: chat.id,
  })
  await waitFor(() => expect(screen.queryByDisplayValue("Confirm tomorrow")).toBeNull())
  expect(apiFetch.mock.calls.every(([url]) => !String(url).includes("Confirm"))).toBe(true)
  state.member = false
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText("This chat or action is no longer available.")
  expect(screen.queryByText(message.body)).toBeNull()
  expect(screen.queryByText("Send to chat")).toBeNull()
})

it("honors read-only access and drops stale messages after a failed authorization check", async () => {
  const { client, state } = await setup()
  state.canCreate = false
  click(chat.title)
  await screen.findByText(message.body)
  expect(screen.queryByText("Manage members")).toBeNull()
  expect(screen.queryByText("Send to chat")).toBeNull()
  state.allowed = false
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText("Could not verify access to team chat for this company.")
  expect(screen.queryByText(message.body)).toBeNull()
})
