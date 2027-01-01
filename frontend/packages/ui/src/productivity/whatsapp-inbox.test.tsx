import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "../../../query-hooks/node_modules/@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { WhatsAppInboxDialog, WhatsAppTools } from "../../../../web/app/(modules)/messages/whatsapp-inbox-dialog"

const rows = vi.hoisted(() => vi.fn())
vi.mock("../../../query-hooks/src/http", () => ({
  fetchQueryList: rows, rqBigIntKey: String,
  coalesceQueryInitialData: (data: unknown) => data,
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ activeCompanyId: 9, activeCompanyReady: true }),
}))
vi.mock("@lumiere/stdb/live", () => ({ useSubscriptionCache: () => ({ subscriptionReady: true }) }))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))

const scope = { organizationId: 7n, companyId: 9n }
const contact = { ...scope, id: "9007199254740993", name: "Central", phone: "hidden-phone" }
const conversation = { ...scope, id: 2, contactId: contact.id, channel: "WhatsApp", lastPreview: "internal draft" }
const message = { ...scope, conversationId: 2, direction: "inbound", status: "received", providerMessageId: "wamid.secret" }
const data: Record<string, unknown[]> = {
  "/api/query/contacts?companyId=9": [contact],
  "/api/query/crm-conversations?companyId=9": [conversation],
  "/api/query/crm-conversation-messages?companyId=9": [
    { ...message, id: 1, body: "counted RWF 485,000" },
    { ...message, id: 2, body: "closed", providerMessageId: "wamid.updated" },
    { ...message, id: 3, body: "outgoing", direction: "outbound" },
  ],
}

const button = (name: string) => screen.getByRole("button", { name })
afterEach(() => {
  cleanup()
  rows.mockReset()
  vi.unstubAllGlobals()
})

async function setup() {
  rows.mockImplementation(async (path: string) => data[path] ?? [])
  const client = new QueryClient()
  client.setQueryData(["contacts", "7"], [{ ...contact, name: "stale-name" }])
  client.setQueryData(["contacts", "7", "company", "9"], [{ ...contact, name: "stale-name" }])
  const content = (scopeKey: string) => (
    <QueryClientProvider client={client}>
      <WhatsAppTools><WhatsAppInboxDialog {...scope} scopeKey={scopeKey} /></WhatsAppTools>
    </QueryClientProvider>
  )
  const view = render(content("actor A"))
  expect(screen.queryByRole("button", { name: "Received messages" })).toBeNull()
  fireEvent.click(button("WhatsApp"))
  expect(rows).not.toHaveBeenCalled()
  fireEvent.click(button("Received messages"))
  await screen.findByText("Central")
  expect(rows).toHaveBeenCalledTimes(3)
  expect(view.baseElement.textContent).not.toMatch(/hidden-phone|internal draft|outgoing|stale-name|wamid/)
  return { client, changeUser: () => view.rerender(content("actor B")) }
}

it("searches received texts and copies only a selected message or a local draft", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard")
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
  try {
    await setup()
    const search = screen.getByRole("searchbox")
    fireEvent.change(search, { target: { value: "outgoing" } })
    expect(screen.queryByText("Central")).toBeNull()
    fireEvent.change(search, { target: { value: "counted" } })
    fireEvent.click(screen.getByText("Central"))
    expect(screen.getByRole("link", { name: "Open CRM contact" }).getAttribute("href"))
      .toBe("/crm?tab=contacts&filter=id%3A9007199254740993")
    expect(screen.queryByText("closed")).toBeNull()
    fireEvent.click(button("Show all received texts"))
    expect(screen.getByText("closed")).toBeTruthy()
    expect(button("Copy report").hasAttribute("disabled")).toBe(true)
    fireEvent.click(screen.getByRole("radio", { name: "counted RWF 485,000" }))
    expect(screen.getByRole("link", { name: "Review this report in a POS session" }).getAttribute("href"))
      .toBe("/pos?tab=admin&cashReportMessageId=1")
    fireEvent.click(button("Copy report"))
    await screen.findByText("Copied to your clipboard. Nothing was sent.")
    fireEvent.click(screen.getByText("Draft a private reply"))
    fireEvent.change(screen.getByLabelText("Reply draft"), { target: { value: "Confirm tomorrow" } })
    fireEvent.click(button("Copy reply"))
    await screen.findByText("Copied to your clipboard. Nothing was sent.")
    expect(writeText.mock.calls).toEqual([["counted RWF 485,000"], ["Confirm tomorrow"]])
    expect(rows).toHaveBeenCalledTimes(3)
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original)
    else Reflect.deleteProperty(navigator, "clipboard")
  }
})

it("immediately drops history and private draft when the actor changes", async () => {
  const { changeUser, client } = await setup()
  fireEvent.click(screen.getByText("Central"))
  fireEvent.change(screen.getByLabelText("Reply draft"), { target: { value: "Private" } })
  await act(async () => { await client.invalidateQueries() })
  expect(screen.getByDisplayValue("Private")).toBeTruthy()
  rows.mockResolvedValue([])
  changeUser()
  expect(screen.queryByText("Central")).toBeNull()
  expect(screen.queryByDisplayValue("Private")).toBeNull()
  await screen.findByText("No incoming WhatsApp texts are available for this company.")
  expect(rows).toHaveBeenCalledTimes(9)
})

it("cannot display cached history when CRM access is revoked", async () => {
  const { client } = await setup()
  fireEvent.click(screen.getByText("Central"))
  rows.mockRejectedValue({ status: 403 })
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText("You do not have access to these records.")
  expect(screen.queryByText("Central")).toBeNull()
  expect(screen.queryByText("closed")).toBeNull()
})
