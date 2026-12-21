import { webcrypto } from "node:crypto"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { UnconfirmedPostedMessageError } from "@lumiere/query-hooks/hooks/mail-message-post"
import { WhatsAppImportDialog } from "../../../../web/app/(modules)/messages/whatsapp-import-dialog"

const actions = vi.hoisted(() => ({ post: vi.fn(), check: vi.fn(), open: vi.fn() }))
vi.mock("@lumiere/query-hooks/hooks/messages", () => ({
  usePostMessage: () => ({ mutateAsync: actions.post }),
  confirmPostedMessage: actions.check,
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))

const contact = { model: "contact", resId: "9007199254740993", label: "Central", value: "contact:9007199254740993" } as const
const props = {
  identity: "user-1",
  organizationId: 1n,
  choices: [contact],
  messages: [],
  onOpenMessage: actions.open,
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string) => screen.getByRole("button", { name })
async function chooseRecord() {
  fireEvent.click(screen.getByRole("combobox", { name: "ERP record" }))
  fireEvent.change(await screen.findByPlaceholderText("Search available records"), { target: { value: "Centr" } })
  fireEvent.click(await screen.findByRole("option", { name: contact.label }))
}

async function prepare() {
  fireEvent.click(button("Import WhatsApp text"))
  const paste = await screen.findByLabelText("Or paste a report or chat excerpt")
  fireEvent.change(paste, { target: { value: "1/2/26, 19:45 - Ava: private\n1/2/26, 19:46 - Sam: counted cash" } })
  fireEvent.click(button("Preview messages"))
  fireEvent.click(screen.getByText("counted cash"))
  fireEvent.change(screen.getByLabelText("Reply draft"), { target: { value: "Reply only" } })
  fireEvent.change(screen.getByLabelText("Chat name for the record"), { target: { value: "Managers" } })
  await chooseRecord()
  fireEvent.click(button("Review comment"))
  return screen.findByRole("button", { name: "Post comment" })
}

it("saves only the confirmed excerpt and checks an uncertain response without resending", async () => {
  actions.post.mockRejectedValueOnce(new UnconfirmedPostedMessageError())
  actions.check.mockResolvedValueOnce({ id: "87" })
  render(<WhatsAppImportDialog {...props} />)
  const post = await prepare()
  expect(actions.post).not.toHaveBeenCalled()
  fireEvent.click(post)
  fireEvent.click(await screen.findByRole("button", { name: "Check outcome" }))
  fireEvent.click(await screen.findByRole("button", { name: "Open comment" }))
  expect(actions.open).toHaveBeenCalledWith("87")
  expect(actions.post).toHaveBeenCalledOnce()
  const payload = actions.post.mock.calls[0]![0]
  expect(payload.body).toContain("Sam · 1/2/26, 19:46")
  expect(payload.body).toContain("counted cash")
  expect(payload.body).not.toMatch(/private|Reply only/)
  expect(actions.check).toHaveBeenCalledWith(1n, {
    model: "contact", resId: 9007199254740993n, idempotencyKey: payload.idempotencyKey,
  })
})

it("removing record access before confirmation blocks posting", async () => {
  const view = render(<WhatsAppImportDialog {...props} />)
  const post = await prepare()
  view.rerender(<WhatsAppImportDialog {...props} choices={[]} />)
  expect(post.hasAttribute("disabled")).toBe(true)
  fireEvent.click(post)
  expect(actions.post).not.toHaveBeenCalled()
})

it("reading a local file and copying a reply never posts a comment or uploads a chat", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard")
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
  try {
    render(<WhatsAppImportDialog {...props} />)
    fireEvent.click(button("Import WhatsApp text"))
    const picker = await screen.findByLabelText(/Open an authorized .txt export/)
    const bytes = new TextEncoder().encode("[03/04/26, 18:07:13] Mia: Report 1")
    const file = new File([], "export.txt", { type: "text/plain" })
    file.arrayBuffer = async () => Uint8Array.from(bytes).buffer
    fireEvent.change(picker, { target: { files: [file] } })
    fireEvent.click(await screen.findByText("Report 1"))
    fireEvent.click(screen.getByText("Draft a private reply"))
    fireEvent.change(screen.getByLabelText("Reply draft"), { target: { value: "Please confirm" } })
    fireEvent.click(button("Copy reply"))
    await screen.findByText("Copied to your clipboard. Nothing was sent.")
    expect(writeText).toHaveBeenCalledWith("Please confirm")
    expect(actions.post).not.toHaveBeenCalled()
    expect(actions.check).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original)
    else Reflect.deleteProperty(navigator, "clipboard")
  }
})

it("an already saved excerpt opens the existing comment without posting", async () => {
  render(<WhatsAppImportDialog {...props} messages={[{
    id: "77", model: "contact", resId: contact.resId,
    body: "WhatsApp excerpt (unverified)\n\n```\nManagers\nSam · 1/2/26, 19:46\n\ncounted cash\n```",
  }]} />)
  fireEvent.click(button("Import WhatsApp text"))
  const paste = await screen.findByLabelText("Or paste a report or chat excerpt")
  fireEvent.change(paste, { target: { value: "1/2/26, 19:46 - Sam: counted cash" } })
  fireEvent.click(button("Preview messages"))
  fireEvent.click(screen.getByText("counted cash"))
  fireEvent.change(screen.getByLabelText("Chat name for the record"), { target: { value: "Managers" } })
  await chooseRecord()
  expect(screen.queryByText("Review comment")).toBeNull()
  fireEvent.click(button("Open comment"))
  expect(actions.open).toHaveBeenCalledWith("77")
  expect(actions.post).not.toHaveBeenCalled()
})
