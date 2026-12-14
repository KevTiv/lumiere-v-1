import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AssistantGuideViewer } from "./assistant-guide-viewer"
import type { GuideDocument } from "../lib/assistant-guide-types"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  cleanup()
})

const saved: GuideDocument = {
  draftKey: "source:7",
  title: "Checks",
  module: "inventory",
  sources: [],
  markdown: "Count pallets.",
  companyId: "9",
  guideId: "1",
  revision: 2,
  reviewState: "draft",
  canWrite: true,
}

describe("editable report viewer", () => {
  it("offers a reversible comparison against the user's current edits before accepting a revision", async () => {
    const onAsk = vi.fn(async () => "Proposed edits\n```markdown\nCount each pallet twice.\n```")
    const onSave = vi.fn()
    render(<AssistantGuideViewer document={saved} onSave={onSave} onAsk={onAsk} />)
    fireEvent.click(screen.getByRole("button", { name: "Edit guide" }))
    fireEvent.change(screen.getByLabelText("Guide content (Markdown)"), {
      target: { value: "My first edit." },
    })
    fireEvent.change(screen.getByLabelText("Ask about this document"), {
      target: { value: "Make the count precise" },
    })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.refine" }))
    const diff = await screen.findByTestId("history-field-diff")
    expect(diff.textContent).toContain("My first edit.")
    expect(diff.textContent).toContain("Count each pallet twice.")
    expect(onAsk).toHaveBeenCalledWith(
      expect.stringContaining("Make the count precise"),
      expect.objectContaining({ markdown: "My first edit." }),
    )
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.apply" }))
    expect(await screen.findByText("Count each pallet twice.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.undo" }))
    expect(screen.getByLabelText("Guide content (Markdown)")).toHaveProperty("value", "My first edit.")
    expect(onSave).not.toHaveBeenCalled()
  })

  it("keeps the original question after a partial revision", async () => {
    render(
      <AssistantGuideViewer
        document={saved}
        onSave={vi.fn()}
        onAsk={async () => "```markdown\nInterrupted"}
      />,
    )
    fireEvent.change(screen.getByLabelText("Ask about this document"), { target: { value: "Revise it" } })
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.refine" }))
    expect((await screen.findByRole("alert")).textContent).toBe("aiChat.output.missing")
    expect(screen.getByLabelText("Ask about this document")).toHaveProperty("value", "Revise it")
    expect(screen.queryByTestId("history-field-diff")).toBeNull()
    expect(screen.getByText("Count pallets.")).toBeTruthy()
  })

  it("compares the prior authorized revision without navigating or overwriting", () => {
    render(
      <AssistantGuideViewer
        document={saved}
        history={[saved, { ...saved, revision: 1, markdown: "Old instructions" }]}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.compare" }))
    const diff = screen.getByTestId("history-field-diff")
    expect(diff.textContent).toContain("Old instructions")
    expect(diff.textContent).toContain("Count pallets.")
    expect(screen.queryByRole("button", { name: "aiChat.output.apply" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "aiChat.output.back" }))
    expect(screen.getByText("Count pallets.")).toBeTruthy()
  })

  it("exports the exact sandboxed document only after a fresh authorized read", async () => {
    const html = '<h1>Case</h1><a href="https://bad.example">Link</a><script>alert()</script><img src="/erp">'
    const onAuthorizeExport = vi.fn().mockRejectedValueOnce(new Error("Revoked")).mockResolvedValue(undefined)
    const createObjectURL = vi.fn((_blob: Blob) => "blob:test")
    const original = globalThis.URL
    vi.stubGlobal(
      "URL",
      class extends original {
        static createObjectURL = createObjectURL
        static revokeObjectURL = vi.fn()
      },
    )
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined)
    render(
      <AssistantGuideViewer
        document={{ ...saved, html, markdown: "```html\n" + html + "\n```" }}
        onAuthorizeExport={onAuthorizeExport}
      />,
    )
    const frame = await screen.findByTitle("Static HTML document preview")
    const download = screen.getByRole("button", { name: "aiChat.output.downloadHtml" })
    fireEvent.click(download)
    expect((await screen.findByRole("alert")).textContent).toBe("Revoked")
    expect(createObjectURL).not.toHaveBeenCalled()
    fireEvent.click(download)
    await waitFor(() => expect(clicked).toHaveBeenCalledOnce())
    const file = createObjectURL.mock.calls[0]![0]
    const body = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsText(file)
    })
    expect(file.type).toBe("text/html;charset=utf-8")
    expect(body).toEqual(frame.getAttribute("srcdoc"))
    expect(body).not.toMatch(/<img|<script|href=|bad\.example/)
  })
})
