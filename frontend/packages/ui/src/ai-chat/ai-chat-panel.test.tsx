import type { ComponentProps } from "react"
import { chooseSelectValue } from "../components/select-test-utils"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { forwardRef, type ReactNode } from "react"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: forwardRef<HTMLDivElement, { children: ReactNode; className?: string }>(
    function MockScrollArea({ children, className }, ref) {
      return <div ref={ref} className={className}><div data-slot="scroll-area-viewport">{children}</div></div>
    },
  ),
}))

vi.mock("./ai-action-draft-card", () => ({
  AiActionDraftCard: ({ draft }: { draft: { draftId: number } }) => (
    <div data-testid="assistant-action-draft">Draft {draft.draftId}</div>
  ),
}))

import { AIChatPanel } from "./ai-chat-panel"

type SendHandler = NonNullable<ComponentProps<typeof AIChatPanel>["onSendMessage"]>

afterEach(cleanup)

describe("AI chat workspace", () => {
  it("keeps a linked message in view when the rest of the transcript arrives later", () => {
    const original = { id: "12", role: "user", content: "Original question", timestamp: new Date() } as const
    const latest = { ...original, id: "34", content: "Newer question" }
    const props = { open: true, onClose: vi.fn(), initialMessages: [original] }
    const history = { open: false, content: null, onToggle: vi.fn(), anchorMessageId: original.id }
    const { rerender } = render(<AIChatPanel {...props} />)
    const target = screen.getByTestId("erp-ai-chat-message-user")
    const viewport = target.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
    target.scrollIntoView = vi.fn(() => { viewport.scrollTop = 20 })
    rerender(<AIChatPanel {...props} history={{ ...history, loading: true }} />)
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    Object.defineProperty(viewport, "scrollHeight", { value: 3000 })
    rerender(<AIChatPanel {...props} history={history} initialMessages={[original, latest]} />)
    expect(document.activeElement).toBe(target)
    expect(viewport.scrollTop).toBe(20)
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it("stages text separately from imports, sends it with a question, and shows filenames in history", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "According to counts.txt, there are 42 eggs." }))
    const onImportFiles = vi.fn()
    const files = [new File(["42 eggs"], "counts.txt"), new File(["notes"], "notes.md")]
    render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments config={{ enableFileUpload: true }}
      onImportFiles={onImportFiles} onSendMessage={onSendMessage} />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    const chooser = screen.getByTestId("erp-ai-chat-context-file-input") as HTMLInputElement
    fireEvent.change(chooser, { target: { files } })
    expect(chooser.value).toBe("")
    expect(onSendMessage).not.toHaveBeenCalled()
    expect(onImportFiles).not.toHaveBeenCalled()
    // Reaching the limit does not disable removal.
    fireEvent.change(chooser, { target: { files: [new File(["x"], "third.tsv")] } })
    fireEvent.click(screen.getAllByRole("button", { name: "aiChat.attachments.remove" })[2]!)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Summarize these files" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Summarize these files", expect.any(String), files))
    await screen.findByText("According to counts.txt, there are 42 eggs.")
    expect(screen.queryByRole("button", { name: "aiChat.attachments.remove" })).toBeNull()
    expect(screen.getByTestId("erp-ai-chat-message-user").textContent).toContain("counts.txt")
    expect(onImportFiles).not.toHaveBeenCalled()
  })

  it("scopes Files tray empty states and import feedback to their own choosers", async () => {
    let reject!: (error: Error) => void
    const onImportFiles = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments config={{ enableFileUpload: true }} onImportFiles={onImportFiles} />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    const attachments = within(screen.getByRole("region", { name: "aiChat.attachments.title" }))
    const imports = within(screen.getByRole("region", { name: "aiChat.import.filesTitle" }))
    expect(attachments.getByText("aiChat.attachments.empty")).toBeTruthy()
    expect(imports.getByText("aiChat.import.noFiles")).toBeTruthy()

    fireEvent.change(attachments.getByTestId("erp-ai-chat-context-file-input"), {
      target: { files: [new File(["question notes"], "context.txt")] },
    })
    expect(attachments.getByRole("listitem").textContent).toContain("context.txt")
    expect(attachments.queryByText("aiChat.attachments.empty")).toBeNull()
    expect(imports.getByText("aiChat.import.noFiles")).toBeTruthy()

    fireEvent.change(imports.getByTestId("erp-ai-chat-file-input"), {
      target: { files: [new File(["name\nEggs"], "products.csv")] },
    })
    const trigger = imports.getByTestId("erp-ai-chat-attach")
    expect(trigger.getAttribute("aria-describedby")).toContain(imports.getByRole("status").id)
    expect(attachments.queryByRole("status")).toBeNull()
    await act(async () => reject(new Error("Unable to save products.csv")))
    expect(trigger.getAttribute("aria-describedby")).toContain(imports.getByRole("alert").id)
    expect(attachments.queryByRole("alert")).toBeNull()
  })

  it("passes staged text files to the streaming transport without falling back", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "File summarized." }))
    const files = [new File(["notes"], "notes.txt")]
    render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments onSendMessage={onSendMessage} />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    fireEvent.change(screen.getByTestId("erp-ai-chat-context-file-input"), { target: { files } })
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Summarize" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Summarize", expect.any(String), files))
    await screen.findByText("File summarized.")
  })

  it("keeps text attachments staged when a history-backed streaming turn is stopped", async () => {
    const files = [new File(["notes"], "notes.txt")]
    const onSendMessage = vi.fn(async () => ({ content: "", stopped: true }))
    render(<AIChatPanel open onClose={vi.fn()} conversationKey="thread" enableChatAttachments onSendMessage={onSendMessage} />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    fireEvent.change(screen.getByTestId("erp-ai-chat-context-file-input"), { target: { files } })
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Summarize" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await screen.findByText("aiChat.progress.stopped")
    expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Summarize", expect.any(String), files)
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Summarize")
    expect(screen.getByRole("button", { name: "aiChat.attachments.remove" })).toBeTruthy()
  })

  it("keeps attachments and the question on read, transport or reported answer failure", async () => {
    for (const reply of [
      async () => { throw new Error("Cannot read notes.txt") },
      async () => ({ content: "Service unavailable", attachmentsConsumed: false }),
    ]) {
      const onSendMessage = vi.fn(reply)
      render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments onSendMessage={onSendMessage} />)
      fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
      const files = [new File(["notes"], "notes.txt")]
      fireEvent.change(screen.getByTestId("erp-ai-chat-context-file-input"), { target: { files } })
      fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Summarize" } })
      fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
      await waitFor(() => expect(onSendMessage).toHaveBeenCalledOnce())
      await waitFor(() => expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Summarize"))
      expect(screen.getByRole("button", { name: "aiChat.attachments.remove" })).toBeTruthy()
      expect(onSendMessage).toHaveBeenCalledOnce()
      cleanup()
    }
  })

  it("rejects unsupported, oversized, empty and excessive context files without sending or importing", () => {
    const send = vi.fn(), imports = vi.fn()
    render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments onSendMessage={send} onImportFiles={imports} />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    for (const files of [
      [new File(["pdf"], "bad.pdf")],
      [new File(["x".repeat(4097)], "big.txt")],
      [new File([], "empty.txt")],
      Array.from({ length: 4 }, () => new File(["notes"], "notes.txt")),
    ]) {
      fireEvent.change(screen.getByTestId("erp-ai-chat-context-file-input"), { target: { files } })
      expect(screen.getByRole("alert").textContent).toBe("aiChat.attachments.invalid")
      expect(screen.queryByRole("button", { name: "aiChat.attachments.remove" })).toBeNull()
    }
    expect(send).not.toHaveBeenCalled()
    expect(imports).not.toHaveBeenCalled()
  })

  it("clears staged text and validation errors when the actor or company changes", () => {
    const props = { open: true, onClose: vi.fn(), enableChatAttachments: true, onSendMessage: vi.fn() }
    const view = render(<AIChatPanel {...props} context={{ companyId: 7 }} importScopeKey="actor-a" />)
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    fireEvent.change(screen.getByTestId("erp-ai-chat-context-file-input"), { target: { files: [new File(["private"], "private.txt")] } })
    expect(screen.getByRole("button", { name: "aiChat.attachments.remove" })).toBeTruthy()
    view.rerender(<AIChatPanel {...props} context={{ companyId: 8 }} importScopeKey="actor-b" />)
    expect(screen.queryByText("private.txt")).toBeNull()
    expect(screen.queryByRole("button", { name: "aiChat.attachments.remove" })).toBeNull()
    expect(props.onSendMessage).not.toHaveBeenCalled()
  })

  it("restores attachment display names from saved messages without staging them for resend", () => {
    render(<AIChatPanel open onClose={vi.fn()} enableChatAttachments initialMessages={[
      { id: "saved", role: "user", content: "Summarize", timestamp: new Date(), attachmentNames: ["saved.txt"] },
    ]} />)
    expect(screen.getByTestId("erp-ai-chat-message-user").textContent).toContain("saved.txt")
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    expect(screen.queryByRole("button", { name: "aiChat.attachments.remove" })).toBeNull()
  })

  it("uses an administrator recovery message until the skills route is available", () => {
    const messages = [{ id: "setup", role: "assistant", content: "AI setup is incomplete.", timestamp: new Date(), recoveryPath: "/ai-skills" }] satisfies NonNullable<ComponentProps<typeof AIChatPanel>["initialMessages"]>
    const props = { open: true, onClose: vi.fn(), initialMessages: messages }
    const { rerender } = render(<AIChatPanel {...props} />)
    expect(screen.getByText("aiChat.skillSetupUnavailable")).toBeTruthy()
    expect(screen.queryByRole("link", { name: "aiSkills.title" })).toBeNull()
    rerender(<AIChatPanel {...props} canOpenSkillSetup />)
    expect(screen.getByRole("link", { name: "aiSkills.title" }).getAttribute("href")).toBe("/ai-skills")
    expect(screen.queryByText("aiChat.skillSetupUnavailable")).toBeNull()
  })

  it("keeps the shell composer mounted when a dock becomes a modal", async () => {
    const host = document.createElement("div")
    document.body.append(host)
    try {
      const onClose = vi.fn()
      const { rerender, unmount } = render(
        <AIChatPanel open docked workspaceHost={host} onClose={onClose} />,
      )
      const input = await screen.findByTestId("erp-ai-chat-input") as HTMLTextAreaElement
      fireEvent.change(input, { target: { value: "Keep the unsent draft" } })
      rerender(<AIChatPanel open workspaceHost={host} onClose={onClose} />)
      const dialog = screen.getByRole("dialog", { name: "aiChat.title" })
      expect(within(dialog).getByTestId("erp-ai-chat-input")).toBe(input)
      expect(input.value).toBe("Keep the unsent draft")
      fireEvent.change(input, { target: { value: "Keep the unsent draft /no-such-skill" } })
      expect(within(dialog).getByText("aiChat.deck.noMatches")).toBeTruthy()
      fireEvent.keyDown(input, { key: "Escape" })
      expect(within(dialog).queryByText("aiChat.deck.noMatches")).toBeNull()
      expect(input.value).toBe("Keep the unsent draft /no-such-skill")
      expect(onClose).not.toHaveBeenCalled()
      fireEvent.keyDown(input, { key: "Escape" })
      expect(onClose).toHaveBeenCalledOnce()
      unmount()
    } finally {
      host.remove()
    }
  })

  it("updates starters with page context and preserves an unsent question without sending", () => {
    const onSendMessage = vi.fn()
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} context={{ module: "settings", activeTab: "imports" }} />)
    expect(screen.getByRole("button", { name: "aiChat.starters.importReview.label" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "aiChat.quickActions.salesSummary" })).toBeNull()
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Keep my question" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.starters.sourceHistory.label" }))
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Keep my question\n\naiChat.starters.sourceHistory.prompt")
    rerender(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} context={{ route: "/sales" }} />)
    expect(screen.getByRole("button", { name: "aiChat.starters.quotationHelp.label" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "aiChat.starters.importReview.label" })).toBeNull()
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Keep my question\n\naiChat.starters.sourceHistory.prompt")
    expect(onSendMessage).not.toHaveBeenCalled()
    rerender(<AIChatPanel open docked onClose={vi.fn()} onSendMessage={onSendMessage} context={{ route: "/sales" }} />)
    expect(screen.queryByRole("button", { name: "aiChat.starters.quotationHelp.label" })).toBeNull()
    expect(screen.queryByRole("group", { name: "aiChat.quickActions.label" })).toBeNull()
  })

  it("prepares ERP actions without sending or replacing unsent work, including after a reply", async () => {
    const onSendMessage = vi.fn()
    render(<AIChatPanel open docked onClose={vi.fn()} onSendMessage={onSendMessage} initialMessages={[{ id: "saved", role: "assistant", content: "Review this invoice.", timestamp: new Date() }]} />)
    await screen.findByText("Review this invoice.")
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Keep my invoice question" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.deck.cards" }))
    fireEvent.click(screen.getByRole("button", { name: "aiChat.quickActions.createDraft" }))
    expect(input.value).toBe("Keep my invoice question")
    expect(screen.getByRole("button", { name: "aiChat.quickActions.createDraft" }).getAttribute("aria-pressed")).toBe("true")
    expect(document.activeElement).toBe(input)
    expect(onSendMessage).not.toHaveBeenCalled()
    expect(screen.getByTestId("erp-ai-chat-message-assistant").textContent).toContain("Review this invoice.")
  })

  it("finds configured skills with slash, selects several without sending, and sends their prompts in selection order", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "Prepared for review." }))
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} config={{ skills: [
      { id: "bank", label: "Reconcile accounts", prompt: "Review reconciliation differences.", keywords: ["bank"] },
    ] }} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Keep this question /bank" } })
    expect(screen.getByRole("button", { name: "Reconcile accounts" }).getAttribute("data-active")).toBe("true")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(input.value).toBe("Keep this question ")
    expect(onSendMessage).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: "Keep this question /report" } })
    fireEvent.keyDown(input, { key: "Tab" })
    expect(within(screen.getByRole("group", { name: "aiChat.quickActions.label" })).getByRole("button", { name: "aiChat.quickActions.generateReport" }).getAttribute("aria-pressed")).toBe("true")
    expect(screen.getAllByRole("button", { name: "aiChat.deck.remove" })).toHaveLength(2)
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Keep this question\n\nReview reconciliation differences.\n\naiChat.quickActions.reportPrompt"))
  })

  it("cycles slash matches without sending and keeps an unmatched query available to edit", () => {
    const onSendMessage = vi.fn()
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "/" } })
    fireEvent.keyDown(input, { key: "ArrowDown" })
    expect(screen.getByRole("button", { name: "aiChat.quickActions.findRecords" }).getAttribute("data-active")).toBe("true")
    fireEvent.keyDown(input, { key: "Enter" })
    expect(input.value).toBe("")
    expect(screen.getByRole("button", { name: "aiChat.quickActions.findRecords" }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.change(input, { target: { value: "/no-such-skill" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onSendMessage).not.toHaveBeenCalled()
    expect(input.value).toBe("/no-such-skill")
    expect(screen.getByText("aiChat.deck.noMatches")).toBeTruthy()
    fireEvent.keyDown(input, { key: "Escape" })
    expect(screen.queryByText("aiChat.deck.noMatches")).toBeNull()
  })

  it("removes a selected skill without changing the typed draft or an in-progress slash query", () => {
    render(<AIChatPanel open onClose={vi.fn()} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.click(screen.getByRole("button", { name: "aiChat.deck.cards" }))
    fireEvent.click(screen.getByRole("button", { name: "aiChat.quickActions.createDraft" }))
    fireEvent.change(input, { target: { value: "Keep this /find" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.deck.remove" }))
    expect(input.value).toBe("Keep this /find")
    expect(screen.queryByRole("group", { name: "aiChat.deck.selected" })).toBeNull()
  })

  it("restores a failed request without duplicating selected skill prompts on retry", async () => {
    const onSendMessage = vi.fn().mockRejectedValueOnce(new Error("Retry this request")).mockResolvedValue({ content: "Prepared." })
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.click(screen.getByRole("button", { name: "aiChat.deck.cards" }))
    fireEvent.click(screen.getByRole("button", { name: "aiChat.quickActions.createDraft" }))
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "New invoice" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("New invoice"))
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(2))
    expect(onSendMessage.mock.calls[0]?.[0]).toBe("New invoice\n\naiChat.quickActions.createDraftPrompt")
    expect(onSendMessage.mock.calls[1]?.[0]).toBe(onSendMessage.mock.calls[0]?.[0])
  })

  it("uses the full dialog layout for error help even when side chat is requested", () => {
    render(<AIChatPanel open docked modal onClose={vi.fn()} />)
    expect(screen.getByTestId("erp-ai-chat-panel").getAttribute("data-mode")).toBe("full")
  })

  it("starts a file-only drop without sending or replacing an unsent question", async () => {
    const onImportFiles = vi.fn(async () => {})
    const onSendMessage = vi.fn()
    const file = new File(["name\nEggs"], "products.csv", { type: "text/csv" })
    render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} onSendMessage={onSendMessage} importCompanyLabel="Mugisha Farm" importTaskContent={<div>Saved farm task</div>} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Keep this question" } })
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files: [file] } })
    await waitFor(() => expect(onImportFiles).toHaveBeenCalledExactlyOnceWith([file]))
    expect(onSendMessage).not.toHaveBeenCalled()
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Keep this question")
    expect(screen.getByTestId("erp-ai-chat-import-tasks").textContent).toContain("Saved farm task")
    expect(screen.getByTitle("Mugisha Farm")).toBeTruthy()
  })

  it("opens current context in side chat without resetting the composer", async () => {
    render(<AIChatPanel open docked onClose={vi.fn()} context={{
      activeView: "Sales",
      selectedData: { selectionSummary: "Quotation SO-023" },
    }} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Keep my question" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.workspace.context" }))
    const popover = await screen.findByRole("dialog", { name: "aiChat.workspace.context" })
    expect(within(popover).getByText("Quotation SO-023")).toBeTruthy()
    fireEvent.keyDown(popover, { key: "Escape" })
    expect(input.value).toBe("Keep my question")
  })

  it("carries the explicit import mode without sending or replacing the instruction", async () => {
    const onImportFiles = vi.fn(async () => {})
    const onSendMessage = vi.fn()
    const file = new File(["name\nEggs"], "products.csv", { type: "text/csv" })
    render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} onSendMessage={onSendMessage} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Please prepare an import from these files" } })
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files: [file] } })
    await waitFor(() => expect(onImportFiles).toHaveBeenCalledExactlyOnceWith([file], "prepare_import"))
    expect(input.value).toBe("Please prepare an import from these files")
    expect(onSendMessage).not.toHaveBeenCalled()
  })

  it("accepts multiple files from the picker and clears it for future selection", async () => {
    const onImportFiles = vi.fn(async () => {})
    render(<AIChatPanel open docked onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} importFileNames={["saved-counts.csv"]} />)
    expect(screen.queryByRole("button", { name: "aiChat.workspace.addFiles" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /^aiChat\.workspace\.files/ }))
    expect(screen.getByRole("listitem").textContent).toContain("saved-counts.csv")
    const files = [new File(["name\nEggs"], "products.csv"), new File(["workbook"], "counts.XLSX")]
    const input = screen.getByTestId("erp-ai-chat-file-input") as HTMLInputElement
    const click = vi.spyOn(input, "click")
    fireEvent.click(screen.getByTestId("erp-ai-chat-attach"))
    expect(click).toHaveBeenCalledOnce()
    fireEvent.change(input, { target: { files } })
    await waitFor(() => expect(onImportFiles).toHaveBeenCalledExactlyOnceWith(files))
    expect(input.value).toBe("")
  })

  it("respects upload configuration and unavailable intake without dispatching", async () => {
    const onImportFiles = vi.fn(async () => {})
    const file = new File(["name\nEggs"], "products.csv")
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} onImportFiles={onImportFiles} />)
    expect(screen.queryByTestId("erp-ai-chat-attach")).toBeNull()
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files: [file] } })
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.unavailable")
    rerender(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} />)
    expect((screen.getByTestId("erp-ai-chat-attach") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files: [file] } })
    expect(onImportFiles).not.toHaveBeenCalled()
  })

  it("leaves ordinary text drags alone", () => {
    const onImportFiles = vi.fn(async () => {})
    render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} />)
    const completed = fireEvent.drop(screen.getByTestId("erp-ai-chat-input"), { dataTransfer: { types: ["text/plain"], files: [] } })
    expect(completed).toBe(true)
    expect(onImportFiles).not.toHaveBeenCalled()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("rejects unsupported, oversized, empty, and excessive file selections before dispatch", () => {
    const onImportFiles = vi.fn(async () => {})
    render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} />)
    const drop = (files: File[]) => fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files } })
    drop([new File(["text"], "instructions.pdf")])
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.unsupportedFile")
    drop([new File([], "empty.csv")])
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.emptyFile")
    drop([new File([new Uint8Array(5_000_001)], "large.csv")])
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.fileTooLarge")
    drop(Array.from({ length: 21 }, (_, index) => new File(["row"], `${index}.csv`)))
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.tooManyFiles")
    drop(Array.from({ length: 5 }, (_, index) => new File([new Uint8Array(4_000_001)], `${index}.csv`)))
    expect(screen.getByRole("alert").textContent).toBe("aiChat.import.totalTooLarge")
    expect(onImportFiles).not.toHaveBeenCalled()
  })

  it("prevents duplicate intake while preparing and shows a recoverable failure", async () => {
    let reject!: (error: Error) => void
    const onImportFiles = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} onImportFiles={onImportFiles} />)
    const transfer = { dataTransfer: { types: ["Files"], files: [new File(["name\nEggs"], "products.csv")] } }
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), transfer)
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), transfer)
    expect(onImportFiles).toHaveBeenCalledOnce()
    const imports = within(screen.getByRole("region", { name: "aiChat.import.filesTitle" }))
    expect(imports.getByRole("status").textContent).toBe("aiChat.import.savingAttachments")
    expect((screen.getByTestId("erp-ai-chat-attach") as HTMLButtonElement).disabled).toBe(true)
    await act(async () => reject(new Error("Check the saved task before retrying.")))
    expect(imports.getByRole("alert").textContent).toBe("Check the saved task before retrying.")
    expect((screen.getByTestId("erp-ai-chat-attach") as HTMLButtonElement).disabled).toBe(false)
  })

  it("hides late intake failures after changing the actor or company scope", async () => {
    let reject!: (error: Error) => void
    const onImportFiles = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} context={{ companyId: 7 }} importScopeKey="actor-one:org-one:7" onImportFiles={onImportFiles} />)
    fireEvent.drop(screen.getByTestId("erp-ai-chat-panel"), { dataTransfer: { types: ["Files"], files: [new File(["private"], "products.csv")] } })
    rerender(<AIChatPanel open onClose={vi.fn()} config={{ enableFileUpload: true }} context={{ companyId: 8 }} importScopeKey="actor-two:org-one:8" onImportFiles={onImportFiles} />)
    await act(async () => reject(new Error("Private old company failure")))
    expect(screen.queryByText("Private old company failure")).toBeNull()
    expect(screen.queryByRole("status")).toBeNull()
    expect((screen.getByTestId("erp-ai-chat-attach") as HTMLButtonElement).disabled).toBe(false)
  })

  it("prepares an error question once without replacing an unsent draft or dispatching it", () => {
    const onSendMessage = vi.fn()
    const request = { id: "error-1", text: "Explain this ERP error using current authorized evidence.\nDisplayed error: Cannot post" }
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "My earlier unsent question" } })
    rerender(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} composerRequest={request} />)
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe(`My earlier unsent question\n\n${request.text}`)
    rerender(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} composerRequest={{ ...request }} />)
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe(`My earlier unsent question\n\n${request.text}`)
    expect(onSendMessage).not.toHaveBeenCalled()
  })

  it("keeps the same composer while error help opens in a keyboard-accessible modal", async () => {
    const onSendMessage = vi.fn()
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Earlier draft" } })
    rerender(<AIChatPanel open modal onClose={vi.fn()} onSendMessage={onSendMessage} composerRequest={{ id: "error-2", text: "Explain the error" }} />)
    expect(await screen.findByRole("dialog")).toBeTruthy()
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Earlier draft\n\nExplain the error")
    expect(onSendMessage).not.toHaveBeenCalled()
  })

  it("reports unavailable assistance without inventing financial data when no transport is configured", async () => {
    render(<AIChatPanel open onClose={vi.fn()} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "@sales sales summary" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await screen.findByText("aiChat.turn.notConfigured")
    expect(screen.queryByText(/284,392|1,847|Revenue:/)).toBeNull()
  })


  it("opens a requested document as an unsaved guide with its ERP sources", async () => {
    const onOpenGuide = vi.fn()
    const content = "## Review this vendor bill\n\n" + "Check the supplier, lines, and linked records before posting. ".repeat(6)
    const source = { kind: "live" as const, trust: "authoritative" as const, entity_type: "account_move", entity_id: "52", href: "/accounting/52" }
    render(<AIChatPanel open docked onClose={vi.fn()} context={{ module: "accounting", companyId: 7 }} config={{ onOpenGuide }} initialMessages={[{ id: "42", role: "assistant", content, timestamp: new Date(), sources: [source], metadata: { runId: 11, outputRequest: { format: "document", module: "accounting" } } }]} />)
    fireEvent.click(await screen.findByTestId("assistant-guide-card"))
    expect(onOpenGuide).toHaveBeenCalledWith({ messageId: "42", draft: expect.objectContaining({ title: "Review this vendor bill", markdown: content, module: "accounting", companyId: "7", runId: "11", sources: [source], draftKey: "message:42" }) })
  })

  it("opens saved guide references without using stored document bodies", async () => {
    const onOpenGuide = vi.fn()
    const reference = { guideId: "9007199254740993", revision: 2, title: "Bill posting guide", module: "accounting" }
    render(<AIChatPanel open onClose={vi.fn()} config={{ onOpenGuide, guideLibraryHref: "/documents/knowledge?module=accounting" }} initialMessages={[{ id: "42", role: "assistant", content: "This guide may help.", timestamp: new Date(), guides: [reference] }]} />)
    fireEvent.click(await screen.findByTestId("assistant-guide-card"))
    expect(onOpenGuide).toHaveBeenCalledWith({ messageId: "42", reference })
    expect(screen.getByRole("link").getAttribute("href")).toBe("/documents/knowledge?module=accounting")
  })

  it("opens both the generated answer and a related saved guide as separate documents", async () => {
    const onOpenGuide = vi.fn()
    const content = "## Current vendor bill checks\n\n" + "Review this bill using the current supplier and linked ERP records. ".repeat(6)
    const reference = { guideId: "9007199254740993", revision: 2, title: "Saved posting procedure", module: "accounting" }
    const source = { kind: "live" as const, trust: "authoritative" as const, entity_type: "account_move", entity_id: "52", href: "/accounting/52" }
    render(<AIChatPanel open docked onClose={vi.fn()} context={{ module: "accounting", companyId: 7 }} config={{ onOpenGuide }} initialMessages={[{ id: "44", role: "assistant", content, timestamp: new Date(), guides: [reference], sources: [source], metadata: { outputRequest: { format: "document", module: "accounting" } } }]} />)
    const cards = await screen.findAllByTestId("assistant-guide-card")
    expect(cards).toHaveLength(2)
    fireEvent.click(screen.getByRole("button", { name: /Saved posting procedure/ }))
    expect(onOpenGuide).toHaveBeenNthCalledWith(1, { messageId: "44", reference })
    fireEvent.click(screen.getByRole("button", { name: /Current vendor bill checks/ }))
    expect(onOpenGuide).toHaveBeenNthCalledWith(2, { messageId: "44", draft: expect.objectContaining({ draftKey: "message:44", markdown: content, module: "accounting", companyId: "7", sources: [source] }) })
  })

  it("offers the single generated HTML fence as a derivative while retaining the answer", async () => {
    const onOpenGuide = vi.fn()
    const html = `<h1>Vendor bill checks</h1><p>${"Check the linked ERP records. ".repeat(10)}</p>`
    const content = `## Vendor bill guide\n\n\`\`\`html\n${html}\n\`\`\``
    render(<AIChatPanel open onClose={vi.fn()} context={{ module: "accounting", companyId: 7 }} config={{ onOpenGuide }} initialMessages={[{ id: "43", role: "assistant", content, timestamp: new Date() }]} />)
    fireEvent.click(await screen.findByTestId("assistant-guide-card"))
    expect(onOpenGuide).toHaveBeenCalledWith({ messageId: "43", draft: expect.objectContaining({ markdown: content, html }) })
  })

  it("does not turn a long answer or a withheld diagnostic into a guide", () => {
    render(<AIChatPanel open onClose={vi.fn()} context={{ companyId: 7 }} config={{ onOpenGuide: vi.fn() }} initialMessages={[
      { id: "1", role: "assistant", content: "No authorized evidence was found. ".repeat(20), timestamp: new Date() },
      { id: "2", role: "assistant", content: "This answer could not be verified and was withheld: structured claims must cover the complete answer content in order", timestamp: new Date(), metadata: { outputRequest: { format: "document", module: "accounting" } } },
    ]} />)
    expect(screen.queryByTestId("assistant-guide-card")).toBeNull()
    expect(screen.queryByText(/structured claims must cover/)).toBeNull()
    expect(screen.getByText("aiChat.turn.withheld")).toBeTruthy()
  })

  it("confirms before replacing a draft from an unsaved conversation", async () => {
    const newChat = vi.fn()
    render(<AIChatPanel open onClose={vi.fn()} history={{ open: false, onToggle: vi.fn(), content: null, onNewChat: newChat }} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Keep until I confirm" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.history.newChat", exact: true }))
    const dialog = await screen.findByRole("alertdialog")
    expect(newChat).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole("button", { name: "aiChat.history.discardDraft", exact: true }))
    expect(input.value).toBe("")
    expect(newChat).toHaveBeenCalledOnce()
  })

  it("does not publish an old scope's late answer into a new scoped panel", async () => {
    let resolve!: (reply: { content: string }) => void
    const oldSend = vi.fn(() => new Promise<{ content: string }>((done) => { resolve = done }))
    const { rerender } = render(<AIChatPanel key="company-7" open onClose={vi.fn()} onSendMessage={oldSend} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Private company seven question" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    rerender(<AIChatPanel key="company-8" open onClose={vi.fn()} initialMessages={[]} />)
    await act(async () => { resolve({ content: "Private company seven answer" }) })
    expect(screen.queryByText("Private company seven question")).toBeNull()
    expect(screen.queryByText("Private company seven answer")).toBeNull()
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("")
  })
  it("shows history-save failure without hiding the available answer", async () => {
    const onSendMessage = vi.fn(async () => ({ content: "Review the posted invoices first." }))
    const { rerender } = render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "What should I review?" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await screen.findByText("Review the posted invoices first.")
    rerender(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} historySaveFailed />)
    expect(screen.getByRole("alert").textContent).toBe("aiChat.historySaveFailed")
    expect(screen.getByText("Review the posted invoices first.")).toBeTruthy()
    expect(onSendMessage).toHaveBeenCalledOnce()
  })
  it("retains a failed request in the editor and shows the transport failure", async () => {
    const onSendMessage = vi.fn(async () => { throw new Error("Service unavailable") })
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Review my current stock" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("aiChat.requestFailed"))
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Review my current stock")
    expect(screen.getByText("Service unavailable")).toBeTruthy()
    expect(onSendMessage).toHaveBeenCalledOnce()
  })

  it("preserves a newer unsent draft when the previous request fails", async () => {
    let fail!: (reason: Error) => void
    const onSendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => { fail = reject }))
    render(<AIChatPanel open onClose={vi.fn()} onSendMessage={onSendMessage} />)
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "First request" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledOnce())
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "New unsent draft" } })
    await act(async () => { fail(new Error("Network unavailable")) })
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("New unsent draft")
    expect(onSendMessage).toHaveBeenCalledOnce()
  })

  it("shows provisional text before completion, then renders the final Markdown and actions", async () => {
    const pending = { id: "turn", userText: "Show the entries", content: "## Current entries", timestamp: new Date(), settled: false } as const
    const props = { open: true, onClose: vi.fn(), conversationKey: "thread" }
    const { rerender } = render(<AIChatPanel {...props} turnProjection={pending} turnProgress="answering" />)
    expect(await screen.findByText("## Current entries")).toBeTruthy()
    expect(screen.queryByText("Journal entry #25")).toBeNull()
    expect(screen.queryByText("Use in form")).toBeNull()
    expect(screen.getByRole("status").textContent).toBe("aiChat.progress.answering")
    rerender(<AIChatPanel {...props} turnProjection={{ ...pending, settled: true, reply: {
      content: "## Current entries\n\n- **Verified**",
      sources: [{ kind: "live", trust: "authoritative", label: "Journal entry #25" }],
    } }} />)
    expect(screen.getByRole("heading", { name: "Current entries" })).toBeTruthy()
    expect(screen.getByText("Verified").closest("li")).toBeTruthy()
    expect(screen.getByText("Use in form")).toBeTruthy()
    expect(screen.getByText("Journal entry #25")).toBeTruthy()
  })

  it("shows a stopped partial reply without actions and preserves its unsent text", async () => {
    let id!: string
    let finish!: (reply: Awaited<ReturnType<SendHandler>>) => void
    const send: SendHandler = (_text, turnId) => {
      id = turnId!
      return new Promise(resolve => { finish = resolve })
    }
    const stop = vi.fn(() => finish({ content: "Partial", stopped: true }))
    const props = { open: true, onClose: vi.fn(), conversationKey: "thread", onSendMessage: send, onStopReply: stop }
    const { rerender } = render(<AIChatPanel {...props} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Check the entries" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    rerender(<AIChatPanel {...props} turnProjection={{ id, userText: "Check the entries", content: "Partial", timestamp: new Date(), settled: false }} />)
    fireEvent.click(screen.getByRole("button", { name: "aiChat.progress.stop" }))
    expect(await screen.findByText("aiChat.progress.partial")).toBeTruthy()
    expect(screen.getByText("Partial")).toBeTruthy()
    expect(screen.queryByText("Use in form")).toBeNull()
    expect(input.value).toBe("Check the entries")
    expect(document.activeElement).toBe(input)
    expect(stop).toHaveBeenCalledOnce()
  })

  it("keeps a second draft through a double submit and panel close, then reloads one saved pair", async () => {
    let finish!: (value: { content: string }) => void
    const send = vi.fn<SendHandler>(() => new Promise(resolve => { finish = resolve }))
    const props = { open: true, onClose: vi.fn(), conversationKey: "docs", onSendMessage: send }
    const panel = render(<AIChatPanel {...props} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Sample document" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    fireEvent.change(input, { target: { value: "Keep this question" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(send).toHaveBeenCalledOnce()
    const turnId = send.mock.calls[0]![1]!
    panel.rerender(<AIChatPanel {...props} open={false} />)
    await act(async () => finish({ content: "One saved answer" }))
    const timestamp = new Date()
    const initialMessages = [
      { id: "1", role: "user", content: "Sample document", timestamp, metadata: { turnId } },
      { id: "2", role: "assistant", content: "One saved answer", timestamp, metadata: { turnId } },
    ] as const
    panel.rerender(<AIChatPanel {...props} initialMessages={[...initialMessages]} />)
    expect((screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement).value).toBe("Keep this question")
    expect(screen.getAllByText("One saved answer")).toHaveLength(1)
    panel.unmount()
    render(<AIChatPanel {...props} initialMessages={[...initialMessages]} />)
    expect(screen.getAllByText("One saved answer")).toHaveLength(1)
    expect(send).toHaveBeenCalledOnce()
  })

  it("reopens an in-flight turn after switching threads and reconciles its persisted answer once", () => {
    const onClose = vi.fn()
    const timestamp = new Date()
    const turnProjection = {
      id: "turn-one",
      userText: "Review these journal entries",
      content: "## Retrieved entries",
      timestamp,
      settled: false as const,
    }
    const { rerender } = render(<AIChatPanel open onClose={onClose} conversationKey="accounting" turnProjection={turnProjection} sendPending />)
    expect(screen.getByText("Review these journal entries")).toBeTruthy()
    expect(screen.getByText("## Retrieved entries")).toBeTruthy()
    expect(screen.queryByText("Use in form")).toBeNull()

    rerender(<AIChatPanel open onClose={onClose} conversationKey="warehouse" />)
    expect(screen.queryByText("Review these journal entries")).toBeNull()
    expect(screen.queryByText("## Retrieved entries")).toBeNull()
    rerender(<AIChatPanel open onClose={onClose} conversationKey="accounting" turnProjection={turnProjection} sendPending />)
    expect(screen.getByText("## Retrieved entries")).toBeTruthy()

    const reply = { content: "## Verified entries" }
    rerender(<AIChatPanel open onClose={onClose} conversationKey="accounting" turnProjection={{ ...turnProjection, settled: true, reply }}
      initialMessages={[
        { id: "saved-prompt", role: "user", content: turnProjection.userText, timestamp, metadata: { turnId: turnProjection.id } },
        { id: "saved-reply", role: "assistant", content: reply.content, timestamp, metadata: { turnId: turnProjection.id } },
      ]} />)
    expect(screen.getAllByText("Review these journal entries")).toHaveLength(1)
    expect(screen.getAllByRole("heading", { name: "Verified entries" })).toHaveLength(1)
    expect(screen.queryByText("## Retrieved entries")).toBeNull()
  })

  it("shows and clears record and attachment scope without resetting the draft", () => {
    const clearSelection = vi.fn()
    const clearFiles = vi.fn()
    render(<AIChatPanel open onClose={vi.fn()} onClearSelection={clearSelection} importCompanyLabel="Mugisha Farm"
      importFocusedFileNames={["journal.csv"]} onClearImportFocus={clearFiles}
      context={{ activeView: "Accounting", activeTab: "journal-entries", selectedData: { selectionSummary: "Journal entry #25" } }} />)
    const input = screen.getByTestId("erp-ai-chat-input") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Keep my draft" } })
    const scope = within(screen.getByTestId("assistant-composer-scope"))
    expect(scope.getByText("Mugisha Farm")).toBeTruthy()
    expect(scope.getByText("Accounting · journal entries")).toBeTruthy()
    expect(scope.getByText("Journal entry #25")).toBeTruthy()
    expect(scope.getByText("journal.csv")).toBeTruthy()
    fireEvent.click(scope.getByRole("button", { name: "aiChat.workspace.clearSelection" }))
    fireEvent.click(scope.getByRole("button", { name: "aiChat.workspace.clearFiles" }))
    expect(clearSelection).toHaveBeenCalledOnce()
    expect(clearFiles).toHaveBeenCalledOnce()
    expect(input.value).toBe("Keep my draft")
    expect(document.activeElement).toBe(input)
  })
  it("opens full-screen with a context selector and uses the existing message transport", async () => {
    const onSendMessage = vi.fn(async () => {
      return { content: "Current results", runId: 42 }
    })
    const onContextChange = vi.fn()
    const onDockToggle = vi.fn()
    render(
      <AIChatPanel
        open
        onClose={vi.fn()}
        onDockToggle={onDockToggle}
        contextOptions={[
          { value: "current", label: "Current page", group: "Context" },
          { value: "module:inventory", label: "Inventory", group: "Modules" },
        ]}
        selectedContext="current"
        onContextChange={onContextChange}
        onSendMessage={onSendMessage}
      />,
    )

    expect(screen.getByTestId("erp-ai-chat-panel").getAttribute("data-mode")).toBe("full")
    chooseSelectValue(
      screen.getByRole("combobox", { name: "aiChat.workspace.contextSelect" }),
      "module:inventory",
    )
    expect(onContextChange).toHaveBeenCalledWith("module:inventory")
    fireEvent.click(screen.getByRole("button", { name: "aiChat.workspace.dockBesideErp" }))
    expect(onDockToggle).toHaveBeenCalledOnce()

    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Show my stock" } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith("Show my stock"))
    expect(await screen.findByText("Current results")).toBeTruthy()
    expect(screen.getByText("Inspect run").getAttribute("href")).toBe("/ai-harness?runId=42")
  })

  it("shows citations and existing draft cards in the side workspace", async () => {
    render(
      <AIChatPanel
        open
        docked
        onClose={vi.fn()}
        initialMessages={[{
          id: "assistant-1",
          role: "assistant",
          content: "A draft is ready",
          timestamp: new Date("2026-10-17T12:00:00Z"),
          sources: [{ kind: "live", trust: "authoritative", label: "Item record" }],
          actions: [{
            id: "action-1",
            type: "draft",
            label: "Review draft",
            draft: {
              draftId: 10,
              reducerName: "inventory.create",
              summary: "Proposed record",
              paramsJson: {},
              confidence: 0.8,
              warnings: [],
              elevated: false,
            },
          }],
        }]}
      />,
    )
    expect(screen.getByTestId("erp-ai-chat-panel").getAttribute("data-mode")).toBe("side")
    expect(await screen.findByText("A draft is ready")).toBeTruthy()
    expect(screen.getByText(/Item record/)).toBeTruthy()
    expect(screen.getByTestId("assistant-action-draft").textContent).toContain("10")
  })
})
