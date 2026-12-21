import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"
import { chatOutputs, outputQuery, readOutputRequest } from "../lib/chat-outputs"
import type { ChatMessage } from "../lib/ai-chat-types"
import { AIChatPanel } from "./ai-chat-panel"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

beforeAll(() => {
  // The shared scroll viewport checks active animations, an API absent from jsdom.
  Element.prototype.getAnimations ??= () => []
})
afterEach(cleanup)

const context = { module: "purchasing", companyId: 7, activeTab: "orders" }
const request = { format: "document", module: "purchasing", workflow: "orders" } as const
const source = {
  kind: "live",
  trust: "authoritative",
  entity_type: "purchase_order",
  entity_id: "88",
} as const
const reply: ChatMessage = {
  id: "42",
  role: "assistant",
  timestamp: new Date(),
  content: "# Delayed shipment\nCall the carrier.",
  sources: [source],
  metadata: { outputRequest: request, runId: 99, companyId: 7 },
}

describe("chat document outputs", () => {
  it("requests a short document separately from the question and opens it with its ERP provenance", async () => {
    const onOpenGuide = vi.fn()
    const onSendMessage = vi.fn(async () => ({
      content: "Check the delay.\n\n```markdown\n# Delayed shipment\nCall the carrier.\n```",
      runId: 99,
      sources: [source],
    }))
    render(
      <AIChatPanel
        open
        onClose={vi.fn()}
        context={context}
        config={{ onOpenGuide }}
        onSendMessage={onSendMessage}
      />,
    )
    const question = "Give me a brief."
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: question } })
    chooseSelectValue(screen.getByRole("combobox", { name: "aiChat.output.format" }), "document")
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    fireEvent.click(await screen.findByTestId("assistant-guide-card"))
    expect(screen.getByText("Check the delay.")).toBeTruthy()
    expect(screen.queryByText("Call the carrier.")).toBeNull()
    expect(onSendMessage).toHaveBeenCalledWith(question, expect.any(String), [], undefined, request)
    expect(onOpenGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          title: "Delayed shipment",
          markdown: reply.content,
          workflow: "orders",
          companyId: "7",
          sources: [source],
          runId: "99",
        }),
      }),
    )
  })

  it("never exposes a stopped stream as a document, even after a complete-looking fence", async () => {
    const content = "Summary\n```html\n<h1>Shipment</h1>\n```"
    let finish!: (value: { content: string; stopped: boolean }) => void
    let id!: string
    const props = { open: true, onClose: vi.fn(), context, config: { onOpenGuide: vi.fn() } }
    const { rerender } = render(
      <AIChatPanel {...props} onSendMessage={async (_, turnId, _files, _retry, output) => {
        id = turnId!
        expect(output).toEqual({ ...request, format: "html" })
        return new Promise(resolve => { finish = resolve })
      }} />,
    )
    chooseSelectValue(screen.getByRole("combobox", { name: "aiChat.output.format" }), "html")
    fireEvent.change(screen.getByTestId("erp-ai-chat-input"), { target: { value: "Prepare HTML." } })
    fireEvent.click(screen.getByTestId("erp-ai-chat-send"))
    rerender(<AIChatPanel {...props} turnProjection={{ id, userText: "Prepare HTML.", content, timestamp: new Date(), settled: false }} />)
    await waitFor(() =>
      expect(screen.getByTestId("erp-ai-chat-message-assistant").textContent).toContain("Shipment"),
    )
    expect(screen.queryByTestId("assistant-guide-card")).toBeNull()
    await act(async () => finish({ content, stopped: true }))
    expect(screen.getByText("aiChat.progress.partial")).toBeTruthy()
    expect(screen.queryByTestId("assistant-guide-card")).toBeNull()
  })

  it("recognizes compact HTML, preserves both caveats and keeps the source out of chat", () => {
    const content = "Summary\n\n```html\n<h1>Order 88</h1>\n```\n\nUnconfirmed ETA."
    const result = chatOutputs(
      { ...reply, content, metadata: { outputRequest: { ...request, format: "html" } } },
      context,
      false,
    )
    expect(result.body).toBe("Summary\n\nUnconfirmed ETA.")
    expect(result.outputs[0]).toMatchObject({
      status: "draft",
      kind: "html",
      draft: { title: "Order 88", markdown: content, html: "<h1>Order 88</h1>" },
    })
    expect(chatOutputs({ ...reply, content, metadata: {} }, context, false).outputs).toHaveLength(1)
  })

  it("keeps malformed HTML requests as inert text and prevents a legacy long-answer fallback", () => {
    const content = "<script>unsafe()</script>".repeat(12)
    const output = chatOutputs(
      { ...reply, content, metadata: { outputRequest: { ...request, format: "html" } } },
      context,
      false,
    )
    expect(output).toEqual({ body: content, missing: true, outputs: [] })
  })

  it("skips withheld, partial, recovery, cross-company, and truncated history turns", () => {
    const turn = { ...reply, guides: [{ guideId: "1", revision: 1 }] }
    expect(chatOutputs(turn, context, true).outputs).toHaveLength(0)
    expect(chatOutputs({ ...turn, stopped: true }, context, false).outputs).toHaveLength(0)
    expect(chatOutputs({ ...turn, contextRecovery: "missing_context" }, context, false).outputs).toHaveLength(
      0,
    )
    for (const metadata of [{ historyTruncated: true }, { outputUnavailable: true }, { companyId: 12 }]) {
      expect(
        chatOutputs({ ...turn, metadata: { ...turn.metadata, ...metadata } }, context, false).outputs,
      ).toHaveLength(0)
    }
  })

  it("uses only validated formatting hints from history, retaining the original module", () => {
    const outputRequest = readOutputRequest(
      JSON.stringify({ outputRequest: { ...request, companyId: 19, title: "Fake" } }),
    )
    expect(outputRequest).toEqual(request)
    expect(
      chatOutputs({ ...reply, metadata: { outputRequest } }, { ...context, module: "sales" }, false)
        .outputs[0],
    ).toMatchObject({
      draft: { module: "purchasing", companyId: "7", title: "Delayed shipment" },
    })
    for (const raw of [
      "{",
      "",
      "{}",
      '{"outputRequest":{"module":"../admin","format":"html"}}',
      '{"outputRequest":{"module":"orders","format":"script"}}',
    ]) {
      expect(readOutputRequest(raw)).toBeUndefined()
    }
    expect(outputQuery("Track")).toBe("Track")
    expect(outputQuery("Track", request)).toContain("markdown code block")
    expect(outputQuery("Track", { ...request, format: "html" })).toContain("static HTML")
  })
})

it("keeps a structured stock scan separate from an HTML request and ordinary chat", async () => {
  const run = vi.fn(async () => ({ content: "No matches" }))
  const onSendMessage = vi.fn(async () => ({ content: "OK" }))
  render(
    <AIChatPanel
      open
      onClose={vi.fn()}
      context={context}
      config={{ onOpenGuide: vi.fn() }}
      onSendMessage={onSendMessage}
      lowStock={{ run }}
    />,
  )
  const input = screen.getByTestId("erp-ai-chat-input")
  const send = screen.getByTestId("erp-ai-chat-send")
  chooseSelectValue(screen.getByRole("combobox", { name: "aiChat.output.format" }), "html")
  fireEvent.change(input, { target: { value: "/low_stock" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(screen.queryByRole("combobox", { name: "aiChat.output.format" })).toBeNull()
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "4" } })
  fireEvent.click(send)
  await waitFor(() => expect(run).toHaveBeenCalledOnce())
  await screen.findByRole("combobox", { name: "aiChat.output.format" })
  expect(onSendMessage).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: "Next question" } })
  fireEvent.click(send)
  await waitFor(() => expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Next question"))
})
