import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AIChatPanel } from "./ai-chat-panel"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

const button = (name: string) => screen.getByRole("button", { name })
const input = () => screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
const send = () => screen.getByTestId("erp-ai-chat-send") as HTMLButtonElement
const selectDraft = () => {
  fireEvent.click(button("aiChat.deck.cards"))
  fireEvent.click(button("aiChat.quickActions.createDraft"))
  fireEvent.click(button("aiChat.deck.close"))
}

describe("chat skills", () => {
  it("searches inside the composer and keeps the selected instruction outside the closed picker", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "OK" }))
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(input(), { target: { value: "Only invoices" } })
    fireEvent.click(button("aiChat.deck.add"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "aiChat.deck.cards" }))
    const search = screen.getByRole("searchbox", { name: "aiChat.deck.search" })
    fireEvent.change(search, { target: { value: "report" } })
    fireEvent.keyDown(search, { key: "Enter" })
    fireEvent.click(button("aiChat.deck.close"))
    expect(input().value).toBe("Only invoices")
    expect(button("aiChat.deck.remove")).toBeTruthy()
    expect(onSendMessage).not.toHaveBeenCalled()
    fireEvent.click(send())
    await waitFor(() => expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull())
    expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Only invoices\n\naiChat.quickActions.reportPrompt")
    fireEvent.change(input(), { target: { value: "Next message" } })
    fireEvent.click(send())
    await waitFor(() => expect(onSendMessage).toHaveBeenLastCalledWith("Next message"))
  })

  it("retains the unsent draft until a specific @ reference is chosen", async () => {
    render(<AIChatPanel open onClose={vi.fn()} />)
    fireEvent.change(input(), { target: { value: "Compare" } })
    fireEvent.click(button("aiChat.deck.add"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "aiChat.deck.reference" }))
    expect(input().value).toBe("Compare")
    fireEvent.click(screen.getByText("@inventory"))
    expect(input().value).toBe("Compare @inventory ")
  })

  it("keeps selections per conversation and clears only the scope whose request succeeded", async () => {
    const turn = Promise.withResolvers<{ content: string }>()
    const props = {
      open: true,
      config: { actionDraftScopeKey: "a" },
      onClose: vi.fn(),
      onSendMessage: () => turn.promise,
    }
    const view = render(<AIChatPanel {...props} conversationKey="one" />)
    selectDraft()
    view.rerender(<AIChatPanel {...props} conversationKey="two" />)
    expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull()
    view.rerender(<AIChatPanel {...props} conversationKey="one" />)
    expect(button("aiChat.deck.remove")).toBeTruthy()
    fireEvent.click(send())
    view.rerender(<AIChatPanel {...props} conversationKey="two" />)
    selectDraft()
    turn.resolve({ content: "Done" })
    await waitFor(() => expect(button("aiChat.deck.remove")).toBeTruthy())
    view.rerender(<AIChatPanel {...props} conversationKey="one" />)
    expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull()
    view.rerender(<AIChatPanel {...props} conversationKey="two" config={{ actionDraftScopeKey: "b" }} />)
    expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull()
  })

  it("preserves selections and text when stopped, sending each instruction only once on retry", async () => {
    const stream = vi
      .fn()
      .mockResolvedValueOnce({ content: "", stopped: true })
      .mockResolvedValue({ content: "OK" })
    render(<AIChatPanel open onClose={vi.fn()} onStreamMessage={stream} />)
    selectDraft()
    fireEvent.change(input(), { target: { value: "A sale" } })
    fireEvent.click(send())
    await waitFor(() => expect(input().value).toBe("A sale"))
    expect(button("aiChat.deck.remove")).toBeTruthy()
    fireEvent.click(send())
    await waitFor(() => expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull())
    expect(stream.mock.calls.map((args) => args[0])).toEqual(
      Array(2).fill("A sale\n\naiChat.quickActions.createDraftPrompt"),
    )
  })

  it("blocks changed or revoked selections until removed, without preventing plain chat", () => {
    const onSendMessage = vi.fn()
    const props = { open: true, onClose: vi.fn(), onSendMessage }
    const skill = { id: "bank", label: "Reconcile", prompt: "Check differences" }
    const view = render(<AIChatPanel {...props} config={{ skills: [skill] }} />)
    fireEvent.change(input(), { target: { value: "April /bank" } })
    fireEvent.keyDown(input(), { key: "Enter" })
    for (const skills of [
      [{ ...skill, prompt: "Different" }],
      [{ ...skill, unavailableReason: "Revoked" }],
      [],
    ]) {
      view.rerender(<AIChatPanel {...props} config={{ skills }} />)
      expect(send().disabled).toBe(true)
      expect(screen.getByRole("alert").textContent).toBe("aiChat.deck.changed")
      fireEvent.keyDown(input(), { key: "Enter" })
      expect(onSendMessage).not.toHaveBeenCalled()
    }
    fireEvent.click(button("aiChat.deck.remove"))
    expect(input().value).toBe("April ")
    expect(send().disabled).toBe(false)
  })

  it("saves only manually entered instructions in the actor and company scope", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "OK" }))
    const props = {
      open: true,
      onClose: vi.fn(),
      onSendMessage,
      config: { actionDraftScopeKey: "actor:org:company" },
    }
    const view = render(<AIChatPanel {...props} />)
    fireEvent.change(input(), { target: { value: "Private invoice 99" } })
    fireEvent.click(button("aiChat.deck.cards"))
    fireEvent.click(button("aiChat.deck.new"))
    const text = screen.getByLabelText("aiChat.deck.instructions") as HTMLTextAreaElement
    expect(text.value).toBe("")
    fireEvent.change(screen.getByLabelText("aiChat.deck.name"), { target: { value: "Short" } })
    fireEvent.change(text, { target: { value: "Use three bullets." } })
    fireEvent.click(button("common.save"))
    expect(window.localStorage.getItem(window.localStorage.key(0)!)).not.toContain("Private invoice")
    expect(onSendMessage).not.toHaveBeenCalled()
    view.rerender(<AIChatPanel {...props} config={{ actionDraftScopeKey: "actor:org:other" }} />)
    fireEvent.click(button("aiChat.deck.cards"))
    expect(screen.queryByRole("button", { name: "Short" })).toBeNull()
    view.rerender(<AIChatPanel {...props} />)
    fireEvent.change(input(), { target: { value: "Review /Short" } })
    fireEvent.keyDown(input(), { key: "Enter" })
    fireEvent.click(send())
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Review\n\nUse three bullets."))
  })
})

describe("governed chat skills", () => {
  it("submits a standalone typed scan and never sends it as a prompt", async () => {
    const run = vi.fn(async () => ({ content: "Checked stock" }))
    const stream = vi.fn()
    const chat = vi.fn()
    render(
      <AIChatPanel open onClose={vi.fn()} lowStock={{ run }} onSendMessage={chat} onStreamMessage={stream} />,
    )
    fireEvent.change(input(), { target: { value: "Hello /low_stock" } })
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(run).not.toHaveBeenCalled()
    const threshold = screen.getByRole("spinbutton", { name: "aiChat.deck.stockThreshold" })
    fireEvent.change(threshold, { target: { value: "5" } })
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(run).not.toHaveBeenCalled()
    expect(screen.getByText("aiChat.deck.stockStandalone")).toBeTruthy()
    fireEvent.change(input(), { target: { value: "" } })
    for (const value of ["", "-2"]) {
      fireEvent.change(threshold, { target: { value } })
      expect(send().disabled).toBe(true)
    }
    fireEvent.change(threshold, { target: { value: "0" } })
    fireEvent.click(send())
    await waitFor(() =>
      expect(run).toHaveBeenCalledExactlyOnceWith(
        {
          skillKey: "low_stock",
          version: 1,
          inputs: { threshold: 0 },
          question: "aiChat.deck.stockQuestion",
        },
        expect.any(String),
      ),
    )
    expect(screen.queryByRole("spinbutton")).toBeNull()
    expect(stream).not.toHaveBeenCalled()
    expect(chat).not.toHaveBeenCalled()
  })

  it("keeps the threshold scoped across thread changes and blocks revoked runs", () => {
    const run = vi.fn()
    const props = { open: true, onClose: vi.fn(), lowStock: { run } }
    const view = render(<AIChatPanel {...props} conversationKey="one" />)
    fireEvent.change(input(), { target: { value: "/low_stock" } })
    fireEvent.keyDown(input(), { key: "Enter" })
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3.5" } })
    view.rerender(<AIChatPanel {...props} conversationKey="two" />)
    expect(screen.queryByRole("spinbutton")).toBeNull()
    view.rerender(<AIChatPanel {...props} conversationKey="one" />)
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("3.5")
    view.rerender(
      <AIChatPanel {...props} conversationKey="one" lowStock={{ run, unavailableReason: "No access" }} />,
    )
    expect(send().disabled).toBe(true)
    fireEvent.keyDown(input(), { key: "Enter" })
    expect(run).not.toHaveBeenCalled()
  })
})

it("hands only the untouched draft to workflow authoring when available", async () => {
  const author = vi.fn()
  const chat = vi.fn()
  render(<AIChatPanel open onClose={vi.fn()} onPrepareWorkflow={author} onSendMessage={chat} />)
  fireEvent.change(input(), { target: { value: "Count one aisle every Monday" } })
  selectDraft()
  fireEvent.click(button("aiChat.deck.add"))
  fireEvent.click(await screen.findByRole("menuitem", { name: "aiChat.deck.workflow" }))
  expect(author).toHaveBeenCalledExactlyOnceWith("Count one aisle every Monday")
  expect(input().value).toBe("Count one aisle every Monday")
  expect(button("aiChat.deck.remove")).toBeTruthy()
  expect(chat).not.toHaveBeenCalled()
})
