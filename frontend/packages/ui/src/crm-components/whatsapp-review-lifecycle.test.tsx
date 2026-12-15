import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WhatsAppDispatchAction } from "../../../../web/app/(modules)/crm/whatsapp-dispatch-action"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string, fallback: string) => fallback ?? key }),
}))

const message = {
  messageId: "9007199254740993",
  senderName: "Test merchant",
  recipient: "***3456",
  body: "Order PO-9 is ready",
}
const reviewId = "a".repeat(64)
const companyId = "7"
const base = `/api/whatsapp/messages/${message.messageId}`

function mountReview({ stopped = false, changed = false } = {}) {
  const requests: { endpoint: string; body: unknown }[] = []
  let delivered = false
  vi.stubGlobal("fetch", async (endpoint: string, init: RequestInit) => {
    requests.push({ endpoint, body: init.body ? JSON.parse(String(init.body)) : null })
    if (endpoint === `${base}/options?companyId=${companyId}`) {
      return Response.json({
        ...message,
        quietHoursAllow: true,
        replyWindowOpen: true,
        optedOut: stopped,
        templates: [],
        dailyLimit: 20,
        transport: { state: "not_attempted", providerAccepted: false },
      })
    }
    if (endpoint === `${base}/preview`) {
      return Response.json({
        ...message,
        reviewId,
        expiresInSeconds: 600,
        recipient: changed ? "***7890" : message.recipient,
      })
    }
    if (endpoint === `${base}/dispatch`) throw new Error("Response lost")
    if (endpoint === `${base}/status?companyId=${companyId}`) {
      return Response.json({
        messageId: message.messageId,
        transport: { state: "accepted", providerAccepted: true },
        deliveryState: delivered ? "delivered" : "queued",
      })
    }
    throw new Error("Unexpected request")
  })
  const view = (company: string) => (
    <WhatsAppDispatchAction messageId={message.messageId} companyId={company} onUseTemplate={vi.fn()} />
  )
  const { rerender } = render(view(companyId))
  fireEvent.click(screen.getByRole("button", { name: "Review and send via WhatsApp" }))
  return {
    requests,
    deliver: () => {
      delivered = true
    },
    changeCompany: () => rerender(view("8")),
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("shows STOP and offers no review or confirmation to an opted-out recipient", async () => {
  const { requests } = mountReview({ stopped: true })
  await screen.findByText(/recipient has opted out/)
  expect(screen.queryByRole("button", { name: /Preview exact message|Confirm and send/ })).toBeNull()
  expect(requests.map((request) => request.endpoint)).toEqual([`${base}/options?companyId=${companyId}`])
})

it("rejects a preview returned for a different recipient", async () => {
  const { requests } = mountReview({ changed: true })
  fireEvent.click(await screen.findByRole("button", { name: "Preview exact message" }))
  expect((await screen.findByRole("alert")).textContent).toContain("recipient changed")
  expect(screen.queryByRole("button", { name: "Confirm and send once" })).toBeNull()
  expect(requests.some((request) => request.endpoint.endsWith("/dispatch"))).toBe(false)
})

it("discards the previous company's preview when switching scope", async () => {
  const { changeCompany } = mountReview()
  fireEvent.click(await screen.findByRole("button", { name: "Preview exact message" }))
  await screen.findByRole("button", { name: "Confirm and send once" })
  changeCompany()
  expect(screen.queryByText(message.body)).toBeNull()
  expect(screen.queryByRole("button", { name: "Confirm and send once" })).toBeNull()
  expect(screen.getByRole("button", { name: "Review and send via WhatsApp" })).toBeTruthy()
})

it("confirms one scoped review, reconciles a lost response and follows delivery without resending", async () => {
  const { requests, deliver } = mountReview()
  fireEvent.click(await screen.findByRole("button", { name: "Preview exact message" }))
  const confirm = await screen.findByRole("button", { name: "Confirm and send once" })
  expect(screen.getByText(message.body)).toBeTruthy()
  expect(screen.getByText(`${message.senderName} → ${message.recipient}`)).toBeTruthy()
  expect(requests.filter(({ body }) => body)).toEqual([
    { endpoint: `${base}/preview`, body: { companyId, choice: { mode: "reply" } } },
  ])
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  await screen.findByText("Recipient delivery: queued")
  expect(screen.getByText("Provider request: accepted")).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(screen.queryByRole("button", { name: "Confirm and send once" })).toBeNull()
  deliver()
  fireEvent.click(screen.getByRole("button", { name: "Refresh status without resending" }))
  await screen.findByText("Recipient delivery: delivered")
  expect(requests.filter(({ endpoint }) => endpoint.endsWith("/dispatch"))).toEqual([
    { endpoint: `${base}/dispatch`, body: { companyId, reviewId } },
  ])
  expect(requests.filter(({ endpoint }) => endpoint.endsWith(`/status?companyId=${companyId}`))).toHaveLength(
    2,
  )
})
