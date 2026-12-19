import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WhatsAppLocalSuggestion } from "../../../../web/app/(modules)/messages/whatsapp-local-suggestion"
import type { HistoryItem } from "../../../../web/app/(modules)/messages/whatsapp-history-types"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key }),
}))

const item: HistoryItem = {
  organizationId: "7", companyId: "8", actorId: "actor", source: "Private group", id: "91",
  timestamp: "4/5/26, 19:50", sender: "Manager", text: "Closing cash RWF 450,000\n<attached: secret.png>",
  occurrence: 1, attachment: { name: "secret.png", mime: "image/png", size: 1024, scan: "pending", ocr: "off" },
  proposal: {
    module: "other", title: "Closing report", date: "2026-05-04", time: "", amount: "", currency: "",
    quantity: "", item: "", store: "Private store", contactId: "917", reference: "", notes: "Reviewer note",
  },
  revision: 3, status: "pending", importedBy: "actor", importedAt: "2026-05-04T20:00:00Z",
  reviewedBy: null, reason: "", appliedId: null,
}

const request = "Suggest changes on this device"
const accept = "Use suggestions in draft"
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
const response = { module: "pos", amount: "450000", currency: "RWF" }

function setup() {
  const prompt = vi.fn().mockResolvedValue(JSON.stringify(response))
  const destroy = vi.fn()
  const create = vi.fn().mockResolvedValue({ prompt, destroy })
  const availability = vi.fn().mockResolvedValue("available")
  const onAccept = vi.fn()
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  vi.stubGlobal("LanguageModel", { availability, create })
  const view = render(<WhatsAppLocalSuggestion item={item} onAccept={onAccept} />)
  return { view, availability, create, prompt, destroy, onAccept, fetch }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("runs only by request and requires a second click before changing an unsaved draft", async () => {
  const { availability, prompt, destroy, onAccept, fetch } = setup()
  expect(availability).not.toHaveBeenCalled()
  click(request)
  await screen.findByText(accept)
  expect(prompt).toHaveBeenCalledOnce()
  expect(JSON.parse(prompt.mock.calls[0]![0])).toEqual({ message: "Closing cash RWF 450,000" })
  expect(destroy).toHaveBeenCalledOnce()
  expect(screen.getByText("POS cash count")).toBeTruthy()
  expect(screen.getByText("450000")).toBeTruthy()
  expect(screen.queryByText("Private store")).toBeNull()
  expect(onAccept).not.toHaveBeenCalled()
  click(accept)
  expect(onAccept).toHaveBeenCalledWith({ ...item.proposal, ...response })
  expect(screen.queryByText(accept)).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it("retains the original draft on unsupported devices and when dismissing a suggestion", async () => {
  const { availability, create, onAccept } = setup()
  availability.mockResolvedValueOnce("downloadable")
  click(request)
  await screen.findByText(/On-device AI is unavailable/)
  expect(create).not.toHaveBeenCalled()
  click(request)
  await screen.findByText(accept)
  click("Dismiss suggestions")
  expect(screen.queryByText(accept)).toBeNull()
  expect(onAccept).not.toHaveBeenCalled()
})

it("drops a stale result after a revision change and never offers analysis of approved reports", async () => {
  const { view, prompt, onAccept, destroy } = setup()
  let complete!: (answer: string) => void
  prompt.mockReturnValueOnce(new Promise<string>(resolve => { complete = resolve }))
  click(request)
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  view.rerender(<WhatsAppLocalSuggestion item={{ ...item, revision: 4 }} onAccept={onAccept} />)
  await act(async () => { complete(JSON.stringify(response)) })
  expect(destroy).toHaveBeenCalled()
  expect(screen.queryByText(accept)).toBeNull()
  view.rerender(<WhatsAppLocalSuggestion item={{ ...item, status: "approved" }} onAccept={onAccept} />)
  expect(screen.queryByText(request)).toBeNull()
  expect(onAccept).not.toHaveBeenCalled()
})
