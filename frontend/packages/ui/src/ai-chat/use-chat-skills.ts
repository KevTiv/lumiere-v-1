"use client"

import { useEffect, useState } from "react"
import { z } from "zod"
import type { ChatSkill } from "../lib/ai-chat-types"

// Persist only explicitly entered plain text. This schema has no executable
// fields, ERP references, or transport options and never reads the chat draft.
export const INSTRUCTION_NAME_LIMIT = 60
export const INSTRUCTION_TEXT_LIMIT = 1200
const instruction = z
  .object({
    id: z.string().regex(/^personal:[a-f0-9-]{36}$/),
    label: z.string().trim().min(1).max(INSTRUCTION_NAME_LIMIT),
    prompt: z.string().trim().min(1).max(INSTRUCTION_TEXT_LIMIT),
  })
  .strict()
const instructions = z.array(instruction).max(32)
export type PersonalInstruction = z.infer<typeof instruction>

function readInstructions(key: string) {
  const raw = window.localStorage.getItem(key)
  return raw ? instructions.parse(JSON.parse(raw)) : []
}

// The panel is keyed by the actor, organization and company. Other tabs can
// change a saved instruction, so invalidate the selected snapshot on change.
export function usePersonalInstructions(scope?: string) {
  const key = scope && `lumiere.chat.instructions.v1:${scope}`
  const [items, setItems] = useState<PersonalInstruction[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!key) return
    const load = () => {
      try {
        setItems(readInstructions(key))
        setError(false)
      } catch {
        setItems([])
        setError(true)
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) load()
    }
    load()
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [key])

  function update(id: string, value?: Pick<PersonalInstruction, "label" | "prompt">) {
    if (!key) return false
    try {
      const current = readInstructions(key)
      const next = current.filter((item) => item.id !== id)
      if (value) next.push({ id, ...value })
      const saved = instructions.parse(next)
      window.localStorage.setItem(key, JSON.stringify(saved))
      setItems(saved)
      setError(false)
      return true
    } catch {
      setError(true)
      return false
    }
  }

  return { enabled: Boolean(key), items, update, error }
}

export type LowStockChoice = Omit<ChatSkill, "prompt"> & {
  id: "low_stock"
  threshold: string
  prompt?: never
}

export type ComposerSkill = ChatSkill | LowStockChoice

export function isLowStockChoice(item: ComposerSkill): item is LowStockChoice {
  return item.id === "low_stock" && "threshold" in item
}

export function stockThreshold(raw: string): number | undefined {
  const value = Number(raw)
  if (raw.trim() && Number.isFinite(value) && value >= 0) return value
}

// Keep the same bounded number of unsent drafts as useAssistantChatHistory.
// Never carry selections over to a new thread, even during a background send.
export function useChatSkillDraft(thread: string) {
  const [drafts, setDrafts] = useState(() => new Map<string, ComposerSkill[]>())
  const selected = drafts.get(thread) ?? []

  function replace(next: ComposerSkill[]) {
    setDrafts((previous) => {
      // An older request must never clear a more recent selection.
      if (previous.has(thread) && previous.get(thread) !== selected) return previous
      const updated = new Map(previous)
      updated.delete(thread)
      if (next.length) updated.set(thread, next)
      if (updated.size > 10) updated.delete(updated.keys().next().value!)
      return updated
    })
  }
  return { selected, replace }
}

export function selectionUnavailable(selected: ComposerSkill[], catalog: ReadonlyMap<string, ComposerSkill>) {
  return selected.some((choice) => {
    const current = catalog.get(choice.id)
    return (
      !current ||
      current.label !== choice.label ||
      current.prompt !== choice.prompt ||
      Boolean(current.unavailableReason)
    )
  })
}
