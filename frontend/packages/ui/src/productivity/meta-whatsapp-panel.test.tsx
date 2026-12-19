import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { MetaWhatsAppPanel } from "../../../../web/app/(modules)/messages/meta-whatsapp-panel"

vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ activeCompanyId: 2, identity: "user-1" }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function chooseNumber() {
  const client = new QueryClient()
  render(<QueryClientProvider client={client}><MetaWhatsAppPanel organizationId={7n} /></QueryClientProvider>)
  fireEvent.click(screen.getByText("Reporting links and API groups"))
  fireEvent.click(await screen.findByText(/Phone number ID/))
}

function setup(verified: boolean) {
  const calls = vi.fn(async (url: string) => {
    if (url === "/api/messaging/whatsapp/accounts?organizationId=7&companyId=2")
      return Response.json({ organizationId: "7", companyId: "2", accounts: [
        { accountId: "9", businessAccountId: "123", phoneNumberId: "456" },
      ] })
    if (url === "/api/messaging/whatsapp/report-number?organizationId=7&companyId=2&accountId=9")
      return verified ? Response.json({ digits: "250700000000" }) : Response.json({}, { status: 403 })
    return Response.json({ error: "ineligible" }, { status: 502 })
  })
  vi.stubGlobal("fetch", calls)
  return calls
}

it("allows a private reporting link independently of API group eligibility", async () => {
  const calls = setup(true)
  await chooseNumber()
  expect(calls).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText("Manage API groups"))
  await screen.findByText(/Meta has not enabled the Groups API/)
  fireEvent.click(screen.getByText("Create reporting link"))
  const field = await screen.findByLabelText("Reporting link") as HTMLInputElement
  expect(field.readOnly).toBe(true)
  expect(field.value).toMatch(/^https:\/\/wa\.me\/250700000000\?text=Store/)
  expect(calls.mock.calls.filter(([url]) => url.includes("/report-number?"))).toHaveLength(1)
  fireEvent.click(screen.getByText("Business numbers"))
  expect(screen.queryByLabelText("Reporting link")).toBeNull()
})

it("shows no reporting link when number verification fails", async () => {
  setup(false)
  await chooseNumber()
  fireEvent.click(screen.getByText("Create reporting link"))
  await screen.findByText(/Could not verify/)
  expect(screen.queryByLabelText("Reporting link")).toBeNull()
  expect(screen.queryByText("Copy reporting link")).toBeNull()
})

const discovered = { id: "group-1", subject: "Store managers", proof: "signed", expiresAt: 1800 }
const grantId = "9007199254740993"
const report = "Cash counted RWF 485000"

async function openGroups({ canManage = true, canSend = true, active = false, failLookup = false } = {}) {
  const accountUrl = "/api/messaging/whatsapp/accounts?organizationId=7&companyId=2"
  const accessUrl = "/api/messaging/whatsapp/group-access?organizationId=7&companyId=2&accountId=9"
  const writes: unknown[] = []
  let allowReplies = active
  let enabled = active
  const now = Math.floor(Date.now() / 1000)
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === accountUrl) return Response.json({
      organizationId: "7", companyId: "2", accounts: [{ accountId: "9", businessAccountId: "123", phoneNumberId: "456" }],
    })
    if (url.startsWith("/api/messaging/whatsapp/groups?")) return failLookup
      ? Response.json({ error: "credentials" }, { status: 502 })
      : Response.json({ groups: [discovered], after: null })
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body))
      writes.push({ body, url })
      enabled = body.action !== "disable"
      allowReplies = body.action === "allowReplies"
      return Response.json({ ok: true })
    }
    if (url === accessUrl) return Response.json({
      groups: enabled ? [{ ...discovered, grantId, enabledAt: now - 90010, allowReplies }] : [],
      canManage, canSend,
    })
    if (url === accessUrl + "&grantId=" + grantId && enabled) return Response.json({
      messages: [
        { id: "10", providerMessageId: "wamid.1", body: report, contactId: "8", sentAt: now - 30 },
        { id: "9", providerMessageId: "wamid.2", body: "Yesterday", contactId: "8", sentAt: now - 90000 },
      ],
      before: null,
    })
    throw new Error("Unexpected request")
  })
  vi.stubGlobal("fetch", fetcher)
  await chooseNumber()
  fireEvent.click(screen.getByText("Manage API groups"))
  return { writes, accessUrl, fetcher }
}

async function press(name: string) {
  const button = await screen.findByRole("button", { name })
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false))
  fireEvent.click(button)
}

it("enables signed group reading first, then separately allows replies to recent sources", async () => {
  const { writes, accessUrl, fetcher } = await openGroups()
  await press("Enable reading")
  expect(writes).toHaveLength(0)
  await press("Enable reading")
  await press("View messages")
  await screen.findByText(report)
  expect(screen.getAllByRole("link", { name: "Review this report in a POS session" })
    .map(link => link.getAttribute("href"))).toEqual([
    "/pos?tab=admin&cashReportMessageId=group-10",
    "/pos?tab=admin&cashReportMessageId=group-9",
  ])
  expect(writes).toEqual([{ url: accessUrl, body: {
    groupId: discovered.id, subject: discovered.subject, proof: discovered.proof, expiresAt: discovered.expiresAt, action: "enable",
  } }])
  expect(screen.queryByText("Reply to this WhatsApp group")).toBeNull()
  await press("Allow replies")
  await press("Allow replies")
  await screen.findByText(/Replies allowed/)
  await press("View messages")
  await screen.findByText(report)
  expect(screen.getAllByText("Reply to this WhatsApp group")).toHaveLength(1)
  expect(writes[1]).toMatchObject({ url: accessUrl + "&grantId=" + grantId, body: { action: "allowReplies", proof: "signed" } })
  expect(fetcher.mock.calls.some(([url]) => url.includes("/reply"))).toBe(false)
})

it("lets administrators revoke during a Meta outage and clears visible history", async () => {
  const { writes, accessUrl } = await openGroups({ active: true, failLookup: true })
  await screen.findByText(/Meta token has expired/)
  await press("View messages")
  await screen.findByText(report)
  await press("Stop reading")
  expect(writes).toHaveLength(0)
  await press("Stop reading")
  await waitFor(() => expect(screen.queryByText(report)).toBeNull())
  expect(writes).toEqual([{ url: accessUrl + "&grantId=" + grantId, body: { action: "disable", groupId: "group-1" } }])
})

it("hides group creation, changes and sends for a reader", async () => {
  await openGroups({ active: true, canManage: false, canSend: false })
  await press("View messages")
  await screen.findByText(report)
  expect(screen.queryByText("Create an API group")).toBeNull()
  expect(screen.queryByText("Stop replies")).toBeNull()
  expect(screen.queryByText("Stop reading")).toBeNull()
  expect(screen.queryByText("Reply to this WhatsApp group")).toBeNull()
})

const membersUrl = "/api/messaging/whatsapp/members"
const memberScope = { organizationId: "7", companyId: "2", accountId: "9", groupId: "group-1", grantId }

it("loads a private invite on demand, then approves only the reviewed request", async () => {
  const { fetcher } = await openGroups({ active: true })
  const commands = () => fetcher.mock.calls.filter(([url]) => url === membersUrl)
    .map(([, init]) => JSON.parse(String(init?.body)))
  await press("Invites and join requests")
  expect(commands()).toEqual([])
  const invite = "https://chat.whatsapp.com/abc123"
  fetcher.mockResolvedValueOnce(Response.json({ invite }))
  await press("Get invite link")
  expect((await screen.findByLabelText("Private invite link") as HTMLInputElement).value).toEqual(invite)
  expect(commands()).toEqual([{ ...memberScope, action: "invite" }])
  fetcher.mockResolvedValueOnce(Response.json({
    requests: [{ label: "•••123", proof: "first" }, { label: "•••456", proof: "second" }], more: true,
  }))
  await press("Check join requests")
  await screen.findByText(/More requests are available/)
  expect(screen.queryByLabelText("Private invite link")).toBeNull()
  fireEvent.click(screen.getAllByRole("button", { name: "Review request" })[1]!)
  expect(screen.queryByText("•••123")).toBeNull()
  expect(screen.getByText("•••456")).toBeTruthy()
  expect(screen.getByText(/Verify this person/)).toBeTruthy()
  expect(commands()).toHaveLength(2)
  fetcher.mockResolvedValueOnce(Response.json({ status: "accepted" }))
  await press("Approve join request")
  await screen.findByText(/Approval submitted/)
  expect(commands()).toEqual([
    { ...memberScope, action: "invite" }, { ...memberScope, action: "requests" },
    { ...memberScope, action: "approve", proof: "second" },
  ])
  expect(fetcher.mock.calls.filter(([url]) => url === membersUrl).every(([, init]) =>
    init?.method === "POST" && init.cache === "no-store")).toBe(true)
  expect(fetcher.mock.calls.some(([url]) => url.includes("/reply"))).toBe(false)
})

it("rejects unsafe invite URLs and treats a lost approval response as uncertain without retry", async () => {
  const { fetcher } = await openGroups({ active: true })
  await press("Invites and join requests")
  fetcher.mockResolvedValueOnce(Response.json({ invite: "https://chat.whatsapp.com.fake.test/secret" }))
  await press("Get invite link")
  await screen.findByText(/Unable to load group details/)
  expect(screen.queryByLabelText("Private invite link")).toBeNull()
  fetcher.mockResolvedValueOnce(Response.json({ requests: [{ label: "•••123", proof: "first" }], more: false }))
  await press("Check join requests")
  await press("Review request")
  fetcher.mockRejectedValueOnce(new Error("provider details"))
  await press("Approve join request")
  await screen.findByText(/Approval outcome unknown/)
  expect(screen.queryByText("provider details")).toBeNull()
  expect(screen.queryByText("Approve join request")).toBeNull()
  expect(fetcher.mock.calls.filter(([url]) => url === membersUrl)).toHaveLength(3)
})

it.each([{ canSend: false }, { canManage: false }])("requires management and send rights for invitations", async rights => {
  await openGroups({ active: true, ...rights })
  await screen.findByText("View messages")
  expect(screen.queryByText("Invites and join requests")).toBeNull()
})
