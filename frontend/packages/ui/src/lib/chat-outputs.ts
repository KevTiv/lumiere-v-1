import { isWithheldAnswerNotice } from "@lumiere/erp-shared/ai-withheld-notice"
import type { ChatContext, ChatMessage } from "./ai-chat-types"
import { extractGuideFence, type GuideDraft, type GuideReference } from "./assistant-guide-types"

export type ChatOutputFormat = "answer" | "document" | "html"
export type ChatOutputRequest = {
  format: Exclude<ChatOutputFormat, "answer">
  module: string
  workflow?: string
}

/** The host resolves a saved selector afresh. A generated draft never grants access. */
export type ChatOutput =
  | { status: "saved"; kind: "guide"; reference: GuideReference }
  | { status: "draft"; kind: "document" | "html"; draft: GuideDraft }

export function readOutputRequest(metadata: unknown): ChatOutputRequest | undefined {
  if (typeof metadata !== "string") return
  try {
    const value = JSON.parse(metadata)?.outputRequest
    if (
      (value?.format !== "document" && value?.format !== "html") ||
      typeof value.module !== "string" ||
      !/^[a-zA-Z0-9_.:-]{1,120}$/.test(value.module)
    )
      return
    const workflow =
      typeof value.workflow === "string" && /^[a-zA-Z0-9_.:-]{1,120}$/.test(value.workflow)
        ? value.workflow
        : undefined
    return { format: value.format, module: value.module, workflow }
  } catch {
    return
  }
}

/** Format only the generation query. The history and ERP action router keep the original question. */
export function outputQuery(question: string, request?: ChatOutputRequest): string {
  if (!request) return question
  const format =
    request.format === "html"
      ? "one closed html code block containing a static HTML report, starting with an h1 title. Use headings, lists and tables. Omit scripts, images, styles, forms, links and external resources"
      : "one closed markdown code block containing the complete document, starting with a # title"
  return `${question}\n\nRequested output: a brief summary, followed by ${format}. Preserve limitations and evidence references. Do not execute ERP actions.`
}

function titleFrom(markdown: string, html?: string) {
  const title = markdown.split("\n").find((line) => line.trim() && !/^\s*(`{3,}|~{3,})/.test(line))
  const heading = html?.match(/<h1\b[^>]*>([^<>]+)<\/h1>/i)?.[1]
  return (heading || title || "")
    .trim()
    .replace(/^#{1,6}\s*/, "")
    .replace(/\*\*/g, "")
    .slice(0, 100)
}

export function chatOutputs(
  message: ChatMessage & { stopped?: boolean },
  context: ChatContext | undefined,
  provisional: boolean,
): { body: string; outputs: ChatOutput[]; missing?: boolean } {
  const content = message.content
  const { metadata } = message
  if (
    message.role !== "assistant" ||
    provisional ||
    message.stopped ||
    isWithheldAnswerNotice(content) ||
    metadata?.historyTruncated ||
    metadata?.outputUnavailable ||
    message.recoveryPath ||
    message.contextRecovery ||
    (metadata?.companyId != null && metadata.companyId !== context?.companyId)
  ) {
    return { body: content, outputs: [] }
  }
  const outputs: ChatOutput[] = (message.guides ?? []).map((reference) => ({
    status: "saved",
    kind: "guide",
    reference,
  }))
  const request = metadata?.outputRequest
  if (!context?.companyId || !content.trim()) return { body: content, outputs }
  const html = extractGuideFence(content, "html")
  const document =
    request?.format === "document" && !html ? extractGuideFence(content, "markdown") : undefined
  if (
    (request?.format === "html" && !html) ||
    (request?.format === "document" && !document && /^ {0,3}(`{3,}|~{3,})/m.test(content))
  ) {
    // Keep an invalid or unfinished generation readable as text only.
    return { body: content, outputs, missing: true }
  }
  if (!request && !html) return { body: content, outputs }
  const markdown = document?.body ?? content
  const draft: GuideDraft = {
    draftKey: `message:${metadata?.turnId ?? message.id}`,
    title: titleFrom(html?.summary ?? markdown, html?.body),
    markdown,
    html: html?.body,
    module: request?.module ?? context.module ?? "general",
    companyId: String(context.companyId),
    workflow: request ? request.workflow : context.activeTab,
    sources: message.sources ?? [],
    originMessageId: message.id,
    runId: metadata?.runId != null ? String(metadata.runId) : undefined,
  }
  outputs.push({ status: "draft", kind: html ? "html" : "document", draft })
  return { body: html?.summary ?? document?.summary ?? content, outputs }
}
