import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WhatsAppSend, WhatsAppCreateGroup } from "../../../../web/app/(modules)/messages/whatsapp-send"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string, opt?: { defaultValue?: string }) => opt?.defaultValue ?? key }),
}))

const scope = { organizationId: "1", companyId: "2" }
const effect = "b".repeat(64)
const checked = { effect, label: "Managers", phoneNumberId: "123", status: "missing" }
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("requires a separate confirmation and checks the same attempt after an uncertain send", async () => {
  const calls = vi.fn()
    .mockResolvedValueOnce(Response.json(checked))
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce(Response.json({ effect, status: "delivered" }))
  vi.stubGlobal("fetch", calls)
  render(<WhatsAppSend {...scope} accountId="3" groupId="g" sourceMessageId="wamid.report" />)
  fireEvent.click(screen.getByText("Reply to this WhatsApp group"))
  fireEvent.change(screen.getByLabelText("WhatsApp reply to send"), { target: { value: "Please verify" } })
  expect(calls).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText("Review before sending"))
  await screen.findByText("Managers")
  expect(screen.getByText(/Everyone in this WhatsApp group/)).toBeTruthy()
  expect(calls).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText("Send now on WhatsApp"))
  await screen.findByText(/Outcome unknown/)
  expect(screen.queryByText("Send now on WhatsApp")).toBeNull()
  fireEvent.click(screen.getByText("Check delivery"))
  await screen.findByText(/Delivery confirmed/)
  const [preview, send, status] = calls.mock.calls.map(([, request]) => JSON.parse(request.body))
  expect(preview).toEqual({ ...scope, accountId: "3", groupId: "g", sourceMessageId: "wamid.report", body: "Please verify", action: "preview" })
  expect(send).toEqual({ ...preview, action: "send", effect })
  expect(status).toEqual({ ...scope, action: "status", effect })
})

it("clears the approved draft on source change and loads authorized reply history without sending", async () => {
  const calls = vi.fn()
    .mockResolvedValueOnce(Response.json(checked))
    .mockResolvedValueOnce(Response.json({ replies: [{ body: "Reviewed yesterday", status: "sent", time: 1781987714 }] }))
  vi.stubGlobal("fetch", calls)
  const view = render(<WhatsAppSend {...scope} messageId="4" />)
  fireEvent.click(screen.getByText("Reply on WhatsApp"))
  fireEvent.change(screen.getByLabelText("WhatsApp reply to send"), { target: { value: "For store 1" } })
  fireEvent.click(screen.getByText("Review before sending"))
  await screen.findByText("Send now on WhatsApp")
  view.rerender(<WhatsAppSend {...scope} messageId="8" />)
  expect(screen.queryByText("Send now on WhatsApp")).toBeNull()
  fireEvent.click(screen.getByText("Reply on WhatsApp"))
  fireEvent.click(screen.getByText("Check my recent replies to this message"))
  await screen.findByText("Reviewed yesterday")
  expect(JSON.parse(calls.mock.calls[1]![1].body)).toEqual({ ...scope, action: "history", messageId: "8" })
})

it("offers no group creation confirmation when the server denies access", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "denied" }, { status: 403 })))
  render(<WhatsAppCreateGroup {...scope} accountId="3" />)
  fireEvent.click(screen.getByText("Create an API group"))
  fireEvent.change(screen.getByLabelText("New WhatsApp group name"), { target: { value: "Store" } })
  fireEvent.click(screen.getByText("Review before sending"))
  await screen.findByText(/Check permissions/)
  expect(screen.queryByText("Create group on WhatsApp")).toBeNull()
})

it("keeps a closed group window read only and sends only the history request", async () => {
  const calls = vi.fn().mockResolvedValue(Response.json({ replies: [{ body: "Prior reply", time: 1781987714, status: "accepted" }] }))
  vi.stubGlobal("fetch", calls)
  const target = { ...scope, accountId: "3", groupId: "g", sourceMessageId: "wamid.report" }
  render(<WhatsAppSend {...target} historyOnly />)
  expect(screen.queryByLabelText("WhatsApp reply to send")).toBeNull()
  fireEvent.click(screen.getByText("Check my recent replies to this message"))
  await screen.findByText("Prior reply")
  expect(calls).toHaveBeenCalledOnce()
  expect(JSON.parse(calls.mock.calls[0]![1].body)).toEqual({ ...target, action: "history" })
})
