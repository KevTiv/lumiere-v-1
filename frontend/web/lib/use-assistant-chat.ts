"use client"

import { useMemo } from "react"
import { useChat } from "@tanstack/ai-react"
import type { AiRagRequest } from "@lumiere/query-hooks/hooks/ai-memory"
import { assistantText, assistantTransport } from "./assistant-ag-client"

/** Keep SDK subscriptions mounted while the panel is hidden or another thread
 * is selected. Changing authority replaces both clients and their messages. */
export function useAssistantChat(authority: string) {
  const transport = useMemo(() => assistantTransport(), [authority])
  const chat = useChat(transport.options)
  const message = chat.messages.at(-1)
  return {
    ask: (request: AiRagRequest, id: string, signal: AbortSignal) => transport.ask(chat, request, id, signal),
    text: (id: string) => message?.id === `${id}:assistant` ? assistantText(message) : "",
    isLoading: chat.isLoading,
    clear: chat.clear,
  }
}
